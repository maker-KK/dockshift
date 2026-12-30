import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets } from './classifier.mjs';
import { extractScriptContext, runPowerShell } from './windows-probe.mjs';

/**
 * Validated, injection-safe Windows control executor + Demo mode state mutator
 * + persistent rotating JSONL Audit Trail (~/.dockshift/audit.jsonl).
 */

const VALID_ACTIONS = new Set(['enable', 'disable', 'start', 'stop', 'restart', 'unload', 'sleep', 'wake', 'shutdown']);
const GENERIC_HOST_STEMS = new Set([
  'powershell',
  'pwsh',
  'cmd',
  'wscript',
  'cscript',
  'python',
  'pythonw',
  'node',
  'rundll32',
  'mshta',
  'java',
  'javaw',
]);
const ALLOWED_SECRET_FILENAMES = new Set(['.api_key', '.gateway_token', '.api_token']);
const MAX_SECRET_BYTES = 4096;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_AUDIT_MEM = 100;
const MAX_AUDIT_BYTES = 2 * 1024 * 1024;

export function psSingleQuote(str) {
  return `'${String(str).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

function validKillablePids(pids) {
  if (!Array.isArray(pids)) return [];
  return [...new Set(pids.map((p) => Number(p)).filter((n) => Number.isInteger(n) && n > 4))];
}

function stripCommentLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((ln) => {
      const t = ln.trim();
      return t && !t.startsWith('#') && !/^rem\s/i.test(t) && !/^\/\//.test(t);
    })
    .join('\n');
}

function readBoundedSecretFile(filePath, allowedBaseDir = null) {
  try {
    if (!filePath) return null;
    const baseName = path.basename(filePath).toLowerCase();
    if (!ALLOWED_SECRET_FILENAMES.has(baseName)) return null;
    const real = fs.realpathSync(filePath);
    if (allowedBaseDir) {
      const realBase = fs.realpathSync(allowedBaseDir);
      const cmpBase = process.platform === 'win32' ? realBase.toLowerCase() : realBase;
      const cmpReal = process.platform === 'win32' ? real.toLowerCase() : real;
      if (cmpReal !== cmpBase && !cmpReal.startsWith(cmpBase + path.sep)) return null;
    }
    const st = fs.statSync(real);
    if (!st.isFile() || st.size === 0 || st.size > MAX_SECRET_BYTES) return null;
    return fs.readFileSync(real, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function defaultAuditLogPath() {
  return path.join(os.homedir(), '.dockshift', 'audit.jsonl');
}

function postLocalJson(port, urlPath, headers = {}, body = '{}', timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
          if (total < MAX_RESPONSE_BYTES) {
            const slice = buf.subarray(0, MAX_RESPONSE_BYTES - total);
            chunks.push(slice);
            total += slice.length;
          }
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Local endpoint request timed out'));
    });
    req.write(payload);
    req.end();
  });
}

function discoverSecretFileForItem(item, { fileNames = [], flagPattern = null } = {}) {
  const ctx = extractScriptContext(item?.command || '', { maxDepth: 3 });
  const combined = stripCommentLines(`${item?.command || ''}\n${ctx.text}`);
  const allowedSet = new Set(fileNames.map((f) => f.toLowerCase()));

  if (flagPattern) {
    const m = combined.match(flagPattern);
    if (m) {
      const candidate = m[1].trim().replace(/^["']|["']$/g, '');
      if (allowedSet.has(path.basename(candidate).toLowerCase())) {
        const val = readBoundedSecretFile(candidate);
        if (val) return val;
      }
    }
  }

  const joinPath = combined.match(/Join-Path\s+\$env:USERPROFILE\s+'([^']+)'/i);
  if (joinPath && process.env.USERPROFILE) {
    const candidate = path.join(process.env.USERPROFILE, joinPath[1]);
    if (allowedSet.has(path.basename(candidate).toLowerCase())) {
      const val = readBoundedSecretFile(candidate, process.env.USERPROFILE);
      if (val) return val;
    }
  }

  // Check sibling directory of any script referenced by the item (e.g., .gateway_token)
  const dirMatches = stripCommentLines(item?.command || '').matchAll(/([A-Za-z]:\\[^"'\r\n]+?\.(?:vbs|ps1|cmd|bat|pyw|py|mjs|js))/gi);
  for (const dm of dirMatches) {
    const baseDir = path.dirname(dm[1].trim());
    for (const fn of fileNames) {
      const val = readBoundedSecretFile(path.join(baseDir, fn), baseDir);
      if (val) return val;
    }
  }
  return null;
}

function discoverApiKeyForItem(item) {
  return discoverSecretFileForItem(item, {
    fileNames: ['.api_key'],
    flagPattern: /--api-key-file\s+"?([A-Za-z]:[^"\r\n]+)"?/i,
  });
}

function discoverGatewayTokenForItem(item) {
  return discoverSecretFileForItem(item, {
    fileNames: ['.gateway_token', '.api_token'],
    flagPattern: /(?:--token-file|--api-token-file|TOKEN_FILE\s*=)\s*(?:BASE_DIR\s*\/\s*)?["']?([A-Za-z]:[^"'\r\n]+)/i,
  });
}

export function buildAdminCommand(item, action) {
  if (item.sourceType === 'service') {
    if (action === 'restart') {
      return `Restart-Service -Name ${psSingleQuote(item.rawName)} -Force`;
    }
    if (action === 'stop' || action === 'disable') {
      return `Stop-Service -Name ${psSingleQuote(item.rawName)} -Force; Set-Service -Name ${psSingleQuote(item.rawName)} -StartupType Manual`;
    }
    return `Set-Service -Name ${psSingleQuote(item.rawName)} -StartupType Automatic; Start-Service -Name ${psSingleQuote(item.rawName)}`;
  }
  if (item.sourceType === 'task') {
    const tName = psSingleQuote(item.rawName);
    const tPath = psSingleQuote(item.taskPath || '\\');
    if (action === 'restart') {
      return `Stop-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}; Start-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}`;
    }
    if (action === 'disable' || action === 'stop') {
      return `Stop-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}; Disable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}`;
    }
    return `Enable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}; Start-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}`;
  }
  const safePids = validKillablePids(item.pids);
  if (safePids.length > 0 && (action === 'stop' || action === 'disable')) {
    return `Stop-Process -Id ${safePids.join(',')} -Force`;
  }
  return '';
}

export class ControlEngine {
  constructor({ demo = false, auditPath = defaultAuditLogPath(), persistAudit = true } = {}) {
    this.demo = Boolean(demo);
    this.auditPath = auditPath;
    this.persistAudit = Boolean(persistAudit && !this.demo);
    this.auditLog = [];
    if (this.persistAudit) {
      this._loadAudit();
    }
  }

  _loadAudit() {
    let fd = null;
    try {
      if (!fs.existsSync(this.auditPath)) return;
      const st = fs.statSync(this.auditPath);
      if (!st.isFile() || st.size === 0) return;
      const readLen = Math.min(st.size, MAX_AUDIT_BYTES);
      const startPos = Math.max(0, st.size - readLen);
      fd = fs.openSync(this.auditPath, 'r');
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, startPos);
      let raw = buf.toString('utf8');
      if (startPos > 0) {
        const nl = raw.indexOf('\n');
        raw = nl >= 0 ? raw.slice(nl + 1) : '';
      }
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const parsed = [];
      for (const ln of lines.slice(-MAX_AUDIT_MEM)) {
        try {
          parsed.push(JSON.parse(ln));
        } catch {
          // skip corrupt line
        }
      }
      this.auditLog = parsed.reverse();
    } catch {
      // ignore load failure
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  _appendAuditDisk(entry) {
    if (!this.persistAudit) return;
    try {
      const dir = path.dirname(this.auditPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(this.auditPath) && fs.statSync(this.auditPath).size >= MAX_AUDIT_BYTES) {
        const bak = `${this.auditPath}.1`;
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
        fs.renameSync(this.auditPath, bak);
      }
      fs.appendFileSync(this.auditPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // fail open so control action result is preserved
    }
  }

  recordAudit(entry) {
    const rec = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...entry,
      message: entry?.message ? redactSecrets(String(entry.message)) : entry?.message,
    };
    this.auditLog.unshift(rec);
    if (this.auditLog.length > MAX_AUDIT_MEM) {
      this.auditLog.length = MAX_AUDIT_MEM;
    }
    this._appendAuditDisk(rec);
    return rec;
  }

  getAuditLog() {
    return [...this.auditLog];
  }

  async executeAction(item, action, stateRef) {
    if (!VALID_ACTIONS.has(action)) {
      throw Object.assign(new Error(`Unsupported action: ${action}`), { status: 400 });
    }
    if (!item) {
      throw Object.assign(new Error('Target item not found'), { status: 404 });
    }
    if (item.protected && ['stop', 'disable', 'shutdown', 'restart', 'unload', 'sleep'].includes(action)) {
      const msg = 'Protected core service cannot be stopped or altered from the dashboard to prevent lockout.';
      this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message: msg });
      return { ok: false, code: 'PROTECTED', message: msg };
    }

    if (this.demo) {
      return this._executeDemoAction(item, action, stateRef);
    }
    return this._executeWindowsAction(item, action);
  }

  _executeDemoAction(item, action, stateRef) {
    const turningOff = action === 'disable' || action === 'stop' || action === 'unload' || action === 'shutdown' || action === 'sleep';
    const prevRam = item.ramMb;
    const prevVram = item.vramMb;

    if (action === 'unload') {
      item.status = 'standby';
      item.modelLoaded = false;
      item.vramMb = 0;
      item.ramMb = Math.min(item.ramMb, 240);
      item.commitMb = Math.min(item.commitMb || 0, 320);
      item.isActive = true;
    } else if (action === 'sleep') {
      item.status = 'standby';
      item.gatewayState = 'sleeping';
      item.vramMb = 0;
      item.isActive = true;
    } else if (action === 'wake') {
      item.status = 'running';
      item.gatewayState = 'running';
      item.isActive = true;
      item.vramMb = item._origVramMb || 1800;
    } else if (action === 'restart') {
      item.status = 'running';
      item.isActive = true;
      item.health = 'ok';
      item.healthState = 'ok';
      item.ramMb = item._origRamMb ?? (item.ramMb || 180);
    } else if (turningOff) {
      item.status = item.sourceType === 'task' || item.sourceType === 'startup' ? 'disabled' : 'stopped';
      item.isActive = false;
      item.enabledAtBoot = false;
      item.ramMb = 0;
      item.commitMb = 0;
      item.vramMb = 0;
    } else {
      item.status = 'running';
      item.isActive = true;
      item.enabledAtBoot = true;
      item.ramMb = item._origRamMb ?? (item.ramMb || 180);
      item.vramMb = item._origVramMb ?? item.vramMb;
    }

    if (item._origRamMb === undefined && prevRam > 0) item._origRamMb = prevRam;
    if (item._origVramMb === undefined && prevVram > 0) item._origVramMb = prevVram;

    if (stateRef?.system) {
      const dRamGb = (prevRam - item.ramMb) / 1024;
      const dVramMb = prevVram - item.vramMb;
      stateRef.system.ramUsedGb = Math.max(4.2, Math.round((stateRef.system.ramUsedGb - dRamGb) * 10) / 10);
      stateRef.system.vramUsedMb = Math.max(850, Math.round(stateRef.system.vramUsedMb - dVramMb));
    }

    const message = `[Demo] ${item.displayName}: ${action} applied`;
    this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: true, message });
    return { ok: true, action, itemId: item.id, message };
  }

  async _executeWindowsAction(item, action) {
    // 1. Live Basalt VRAM unload (no admin elevation required!)
    if (action === 'unload' && item.supportsUnload && item.unloadPort) {
      if (!Array.isArray(item.ports) || !item.ports.includes(Number(item.unloadPort))) {
        const message = `Unload port ${item.unloadPort} is not owned by this item.`;
        this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
        return { ok: false, code: 'UNLOAD_FAILED', message };
      }
      try {
        const key = discoverApiKeyForItem(item);
        const headers = key ? { Authorization: `Bearer ${key}` } : {};
        const res = await postLocalJson(item.unloadPort, '/v1/unload', headers, '{}');
        if (res.status >= 200 && res.status < 300) {
          const message = `Unloaded model on 127.0.0.1:${item.unloadPort} (VRAM freed)`;
          this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: true, message });
          return { ok: true, action, itemId: item.id, message };
        }
        throw new Error(`HTTP ${res.status}: ${redactSecrets(res.body.slice(0, 120))}`);
      } catch (err) {
        const message = `Unload failed: ${redactSecrets(err.message)}`;
        this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
        return { ok: false, code: 'UNLOAD_FAILED', message };
      }
    }

    // 2. On-Demand gateway Sleep / Wake (no admin elevation required!)
    if ((action === 'sleep' || action === 'wake') && item.supportsSleepWake && item.gatewayPort) {
      if (!Array.isArray(item.ports) || !item.ports.includes(Number(item.gatewayPort))) {
        const message = `Gateway port ${item.gatewayPort} is not owned by this item.`;
        this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
        return { ok: false, code: 'GATEWAY_CONTROL_FAILED', message };
      }
      try {
        const token = discoverGatewayTokenForItem(item);
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await postLocalJson(
          item.gatewayPort,
          action === 'sleep' ? '/gateway/sleep' : '/gateway/wake',
          headers,
          '{}',
          action === 'wake' ? 60000 : 20000,
        );
        if (res.status >= 200 && res.status < 300) {
          const message = `Gateway ${action} succeeded on 127.0.0.1:${item.gatewayPort}`;
          this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: true, message });
          return { ok: true, action, itemId: item.id, message };
        }
        throw new Error(`HTTP ${res.status}: ${redactSecrets(res.body.slice(0, 140))}`);
      } catch (err) {
        const message = `Gateway ${action} failed: ${redactSecrets(err.message)}`;
        this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
        return { ok: false, code: 'GATEWAY_CONTROL_FAILED', message };
      }
    }

    // 3. Honest elevation boundary check
    if (item.requiresAdmin) {
      const adminCommand = buildAdminCommand(item, action);
      const message = 'Administrator privileges are required for this Windows service or elevated task.';
      this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
      return { ok: false, code: 'ADMIN_REQUIRED', message, adminCommand };
    }

    try {
      let script = '';
      if (item.sourceType === 'wsl') {
        if (action === 'shutdown' || action === 'stop' || action === 'disable') {
          script = 'wsl.exe --shutdown';
        } else if (action === 'restart') {
          script = 'wsl.exe --shutdown; Start-Sleep -Seconds 2; Start-Process wsl.exe -WindowStyle Hidden -ArgumentList "--exec","/bin/true"';
        } else {
          script = 'Start-Process wsl.exe -WindowStyle Hidden -ArgumentList "--exec","/bin/true"';
        }
      } else if (item.sourceType === 'task') {
        const tName = psSingleQuote(item.rawName);
        const tPath = psSingleQuote(item.taskPath || '\\');
        const safePids = validKillablePids(item.pids);
        const pidKill =
          safePids.length > 0
            ? `Stop-Process -Id ${safePids.join(',')} -Force -ErrorAction SilentlyContinue;`
            : '';
        if (action === 'restart') {
          script = `Stop-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction SilentlyContinue; ${pidKill} Start-Sleep -Milliseconds 600; Enable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction Stop | Out-Null; Start-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction Stop`;
        } else if (action === 'disable' || action === 'stop') {
          script = `Stop-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction SilentlyContinue; ${pidKill} Disable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction Stop | Out-Null`;
        } else {
          script = `Enable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction Stop | Out-Null; Start-ScheduledTask -TaskPath ${tPath} -TaskName ${tName} -ErrorAction SilentlyContinue`;
        }
      } else if (item.sourceType === 'startup') {
        const regPath =
          item.startupKind === 'startup-folder'
            ? 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'
            : 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
        const valName = psSingleQuote(item.rawName);
        const enableBytes = '@(2,0,0,0,0,0,0,0,0,0,0,0)';
        const disableBytes = '@(3,0,0,0,0,0,0,0,0,0,0,0)';
        const turningOff = action === 'disable' || action === 'stop';
        const bytesExpr = turningOff ? disableBytes : enableBytes;
        const safeProcName =
          item.processName &&
          /^[a-z0-9._-]+$/i.test(item.processName) &&
          !GENERIC_HOST_STEMS.has(item.processName.toLowerCase().replace(/\.exe$/i, ''))
            ? item.processName
            : '';
        const safePids = validKillablePids(item.pids);
        const procStop =
          (turningOff || action === 'restart') && safeProcName
            ? `Stop-Process -Name ${psSingleQuote(safeProcName)} -Force -ErrorAction SilentlyContinue;`
            : (turningOff || action === 'restart') && safePids.length > 0
              ? `Stop-Process -Id ${safePids.join(',')} -Force -ErrorAction SilentlyContinue;`
              : '';
        const lnkLaunch =
          (!turningOff && item.startupKind === 'startup-folder' && (action === 'restart' || item.status !== 'running'))
            ? `$lnk = Join-Path "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup" ${valName}; if (Test-Path $lnk) { Start-Process -FilePath $lnk -WindowStyle Hidden -ErrorAction SilentlyContinue };`
            : '';
        if (action === 'restart') {
          script = `${procStop} Start-Sleep -Milliseconds 500; ${lnkLaunch}`;
        } else {
          script = `New-Item -Path ${psSingleQuote(regPath)} -Force | Out-Null; Set-ItemProperty -Path ${psSingleQuote(regPath)} -Name ${valName} -Type Binary -Value ([byte[]]${bytesExpr}); ${procStop} ${lnkLaunch}`;
        }
      } else if (item.sourceType === 'listener') {
        if ((action === 'stop' || action === 'disable') && item.pids && item.pids.length > 0) {
          const validPids = validKillablePids(item.pids);
          if (validPids.length === 0) throw new Error('No stoppable PID');
          script = `Stop-Process -Id ${validPids.join(',')} -Force -ErrorAction Stop`;
        } else {
          return {
            ok: false,
            code: 'MANUAL_START',
            message: 'Ad-hoc listeners can be stopped directly, but should be restarted from their parent project.',
          };
        }
      }

      if (!script) {
        return { ok: false, code: 'UNSUPPORTED', message: 'Action not supported for this item type.' };
      }

      await runPowerShell(script, { timeoutMs: 15000 });
      const message = `${item.displayName}: ${action} completed`;
      this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: true, message });
      return { ok: true, action, itemId: item.id, message };
    } catch (err) {
      const rawMsg = err.stderr || err.message || 'Execution failed';
      const needsAdmin = /Access is denied|0x80070005|PermissionDenied|액세스가 거부/i.test(rawMsg);
      const message = needsAdmin
        ? 'Administrator privileges are required to modify this item.'
        : rawMsg.slice(0, 180);
      this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
      return {
        ok: false,
        code: needsAdmin ? 'ADMIN_REQUIRED' : 'EXEC_ERROR',
        message,
        adminCommand: needsAdmin ? buildAdminCommand(item, action) : undefined,
      };
    }
  }
}
