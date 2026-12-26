import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { runPowerShell } from './windows-probe.mjs';

/**
 * Validated, injection-safe Windows control executor + Demo mode state mutator
 * + transparent in-memory Audit Trail.
 */

const VALID_ACTIONS = new Set(['enable', 'disable', 'start', 'stop', 'unload', 'shutdown']);

function psSingleQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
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
        let data = '';
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, body: data });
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

function discoverApiKeyForItem(item) {
  // Dynamically inspect the item's own script/command for --api-key-file (never hardcodes paths)
  const sources = [item.command || ''];
  const ps1Match = (item.command || '').match(/([A-Za-z]:\\[^"]+\.ps1)/i);
  if (ps1Match && fs.existsSync(ps1Match[1])) {
    try {
      sources.push(fs.readFileSync(ps1Match[1], 'utf8'));
    } catch {
      // ignore
    }
  }
  const combined = sources.join('\n');
  const direct = combined.match(/--api-key-file\s+"?([A-Za-z]:[^"\r\n]+)"?/i);
  if (direct && fs.existsSync(direct[1].trim())) {
    return fs.readFileSync(direct[1].trim(), 'utf8').trim();
  }
  const joinPath = combined.match(/Join-Path\s+\$env:USERPROFILE\s+'([^']+)'/i);
  if (joinPath && process.env.USERPROFILE) {
    const candidate = path.join(process.env.USERPROFILE, joinPath[1]);
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8').trim();
    }
  }
  return null;
}

export function buildAdminCommand(item, action) {
  if (item.sourceType === 'service') {
    if (action === 'stop' || action === 'disable') {
      return `Stop-Service -Name ${psSingleQuote(item.rawName)} -Force; Set-Service -Name ${psSingleQuote(item.rawName)} -StartupType Manual`;
    }
    return `Set-Service -Name ${psSingleQuote(item.rawName)} -StartupType Automatic; Start-Service -Name ${psSingleQuote(item.rawName)}`;
  }
  if (item.sourceType === 'task') {
    const tName = psSingleQuote(item.rawName);
    const tPath = psSingleQuote(item.taskPath || '\\');
    if (action === 'disable' || action === 'stop') {
      return `Stop-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}; Disable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}`;
    }
    return `Enable-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}; Start-ScheduledTask -TaskPath ${tPath} -TaskName ${tName}`;
  }
  if (item.pids && item.pids.length > 0 && (action === 'stop' || action === 'disable')) {
    return `Stop-Process -Id ${item.pids.join(',')} -Force`;
  }
  return '';
}

export class ControlEngine {
  constructor({ demo = false } = {}) {
    this.demo = demo;
    this.auditLog = [];
  }

  recordAudit(entry) {
    this.auditLog.unshift({
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...entry,
    });
    if (this.auditLog.length > 100) {
      this.auditLog.length = 100;
    }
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
    if (item.protected && (action === 'stop' || action === 'disable' || action === 'shutdown')) {
      const msg = 'Protected core service cannot be stopped from the dashboard to prevent lockout.';
      this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message: msg });
      return { ok: false, code: 'PROTECTED', message: msg };
    }

    if (this.demo) {
      return this._executeDemoAction(item, action, stateRef);
    }
    return this._executeWindowsAction(item, action);
  }

  _executeDemoAction(item, action, stateRef) {
    const turningOff = action === 'disable' || action === 'stop' || action === 'unload' || action === 'shutdown';
    const prevRam = item.ramMb;
    const prevVram = item.vramMb;

    if (action === 'unload') {
      item.status = 'standby';
      item.vramMb = 0;
      item.ramMb = Math.min(item.ramMb, 240);
      item.commitMb = Math.min(item.commitMb || 0, 320);
      item.isActive = true;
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
      try {
        const key = discoverApiKeyForItem(item);
        const headers = key ? { Authorization: `Bearer ${key}` } : {};
        const res = await postLocalJson(item.unloadPort, '/v1/unload', headers, '{}');
        if (res.status >= 200 && res.status < 300) {
          const message = `Unloaded model on 127.0.0.1:${item.unloadPort} (VRAM freed)`;
          this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: true, message });
          return { ok: true, action, itemId: item.id, message };
        }
        throw new Error(`HTTP ${res.status}: ${res.body.slice(0, 120)}`);
      } catch (err) {
        const message = `Unload failed: ${err.message}`;
        this.recordAudit({ itemId: item.id, name: item.displayName, action, ok: false, message });
        return { ok: false, code: 'UNLOAD_FAILED', message };
      }
    }

    // 2. Honest elevation boundary check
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
        } else {
          script = 'Start-Process wsl.exe -WindowStyle Hidden -ArgumentList "--exec","/bin/true"';
        }
      } else if (item.sourceType === 'task') {
        const tName = psSingleQuote(item.rawName);
        const tPath = psSingleQuote(item.taskPath || '\\');
        const pidKill =
          item.pids && item.pids.length > 0
            ? `Stop-Process -Id ${item.pids.map((p) => Number(p)).filter(Number.isInteger).join(',')} -Force -ErrorAction SilentlyContinue;`
            : '';
        if (action === 'disable' || action === 'stop') {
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
        const procStop =
          turningOff && item.processName && /^[a-z0-9._-]+$/i.test(item.processName)
            ? `Stop-Process -Name ${psSingleQuote(item.processName)} -Force -ErrorAction SilentlyContinue;`
            : turningOff && item.pids && item.pids.length > 0
              ? `Stop-Process -Id ${item.pids.map((p) => Number(p)).filter(Number.isInteger).join(',')} -Force -ErrorAction SilentlyContinue;`
              : '';
        // When re-enabling a Startup Folder shortcut (.lnk) that isn't running yet, launch it immediately
        const lnkLaunch =
          !turningOff && item.startupKind === 'startup-folder' && item.status !== 'running'
            ? `$lnk = Join-Path "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup" ${valName}; if (Test-Path $lnk) { Start-Process -FilePath $lnk -WindowStyle Hidden -ErrorAction SilentlyContinue };`
            : '';
        script = `New-Item -Path ${psSingleQuote(regPath)} -Force | Out-Null; Set-ItemProperty -Path ${psSingleQuote(regPath)} -Name ${valName} -Type Binary -Value ([byte[]]${bytesExpr}); ${procStop} ${lnkLaunch}`;
      } else if (item.sourceType === 'listener') {
        if ((action === 'stop' || action === 'disable') && item.pids && item.pids.length > 0) {
          const validPids = item.pids.map((p) => Number(p)).filter((n) => Number.isInteger(n) && n > 4);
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
      const needsAdmin = /Access is denied|0x80070005|PermissionDenied/i.test(rawMsg);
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
