import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  classifyItem,
  estimateMobilityImpact,
  isProtectedItem,
  recommendModeDefaults,
  redactSecrets,
} from './classifier.mjs';
import { parseNvidiaSmiRows } from './telemetry.mjs';

const execFileAsync = promisify(execFile);

const SKIP_PROBE_PORTS = new Set([22, 135, 139, 445, 2179, 5040, 5357, 7680, 13508, 14430, 14440, 16107, 16117, 29678]);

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

const BINDING_RANK = { wildcard: 4, lan: 3, tailnet: 2, other: 1, loopback: 0 };

function quickBindingRank(addr) {
  const clean = String(addr || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (clean === '0.0.0.0' || clean === '::' || clean === '*') return BINDING_RANK.wildcard;
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return BINDING_RANK.loopback;
  if (/^100\.(?:[6-9]\d|1[01]\d|12[0-7])\./.test(clean) || clean.startsWith('fd7a:')) return BINDING_RANK.tailnet;
  if (/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(clean)) return BINDING_RANK.lan;
  return BINDING_RANK.other;
}

function recordListenAddress(map, port, addr) {
  const next = addr || '127.0.0.1';
  if (!map[port] || quickBindingRank(next) > quickBindingRank(map[port])) {
    map[port] = next;
  }
}

const GENERIC_BINS = new Set([
  'python.exe',
  'pythonw.exe',
  'node.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'wscript.exe',
  'cscript.exe',
  'basalt.exe',
  'llama-server.exe',
  'uvicorn.exe',
  'run-ps-hidden.vbs',
  'server.exe',
  'server.py',
  'server.mjs',
  'server.js',
  'gateway.py',
  'worker.py',
  'bridge.py',
  'main.py',
  'app.py',
  'index.js',
  'index.mjs',
  'run.py',
  'start.ps1',
  'cli.py',
]);

const UPSTREAM_CONTEXT_RE = /(?:upstream|llm[-_]url|llm[-_]smart[-_]url|llm[-_]fallback[-_]url|embedding[-_]url|remote[-_]url|hub[-_]url|agentmem[-_]url|backend[-_]url)/i;

/**
 * Encodes a PowerShell script to UTF-16LE Base64 for safe -EncodedCommand execution
 * (immune to shell quoting & escaping pitfalls).
 */
export function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export async function runPowerShell(script, { timeoutMs = 25000 } = {}) {
  const encoded = encodePowerShell(
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n${script}`,
  );
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function httpGetJson(port, urlPath, timeoutMs = 500) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        timeout: timeoutMs,
        headers: {
          'X-DockShift-No-Wake': '1',
          'X-Voicebox-No-Wake': '1',
          Accept: 'application/json',
        },
      },
      (res) => {
        const contentType = String(res.headers['content-type'] || '').toLowerCase();
        let data = '';
        res.on('data', (chunk) => {
          if (data.length < 16384) data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            resolve({ ok: false, status: res.statusCode, json: null });
            return;
          }
          if (contentType && !contentType.includes('json') && !data.trim().startsWith('{')) {
            resolve({ ok: false, status: res.statusCode, json: null });
            return;
          }
          try {
            const parsed = JSON.parse(data);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              resolve({ ok: true, status: res.statusCode, json: parsed });
              return;
            }
          } catch {
            // non-JSON
          }
          resolve({ ok: false, status: res.statusCode, json: null });
        });
      },
    );
    req.on('error', () => resolve({ ok: false, status: 0, json: null }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, json: null });
    });
  });
}

function summarizeHealthResponse(endpoint, httpStatus, json) {
  let healthState = 'ok';
  const reasons = [];

  if (json.ok === false) {
    healthState = 'degraded';
    reasons.push('ok=false');
  }
  if (json.auth_valid === false) {
    healthState = 'degraded';
    reasons.push('auth_valid=false');
  }
  const st = String(json.status || '').toLowerCase();
  if (st === 'error' || st === 'degraded' || st === 'unhealthy') {
    healthState = 'degraded';
    reasons.push(`status=${json.status}`);
  }
  if (json.kill_switch?.active === true) {
    reasons.push('kill_switch=active');
  }

  return {
    endpoint,
    httpStatus,
    healthState,
    healthDetail: reasons.length > 0 ? redactSecrets(reasons.join(', ')) : null,
    service: json.service || null,
    model: json.model || null,
    loaded: typeof json.loaded === 'boolean' ? json.loaded : null,
    loading: typeof json.loading === 'boolean' ? json.loading : null,
    on_demand: json.on_demand === true || typeof json.backend_state === 'string',
    backend_state: typeof json.backend_state === 'string' ? json.backend_state : null,
    vram_mib: typeof json.vram_mib === 'number' ? json.vram_mib : null,
    idle_seconds: typeof json.idle_seconds === 'number' ? json.idle_seconds : null,
    idle_timeout_seconds: typeof json.idle_timeout_seconds === 'number' ? json.idle_timeout_seconds : null,
    active_memories: typeof json.active_memories === 'number' ? json.active_memories : null,
    max_context: typeof json.max_context === 'number' ? json.max_context : null,
    auth_valid: typeof json.auth_valid === 'boolean' ? json.auth_valid : null,
    kill_switch: json.kill_switch || null,
    version: json.version || null,
  };
}

/**
 * Probes a local HTTP port SAFELY:
 * ALWAYS checks GET /gateway/ping FIRST so on-demand gateways (Voicebox, Cohere ASR, etc.)
 * never get woken up by a /health probe.
 */
export async function probeLocalHealth(port, timeoutMs = 500) {
  // 1. Safe non-waking ping first
  const ping = await httpGetJson(port, '/gateway/ping', timeoutMs);
  if (ping.ok && ping.json) {
    return summarizeHealthResponse('/gateway/ping', ping.status, ping.json);
  }

  // 2. Fallback to standard /health -> /api/health
  for (const ep of ['/health', '/api/health']) {
    const res = await httpGetJson(port, ep, timeoutMs);
    if (res.ok && res.json) {
      return summarizeHealthResponse(ep, res.status, res.json);
    }
  }
  return null;
}

async function runWithConcurrency(items, limit, worker) {
  const results = [];
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

function normalizeScriptText(raw) {
  // Normalize VBScript doubled quotes (""C:\foo\bar.ps1"") -> "C:\foo\bar.ps1"
  return String(raw || '').replace(/""/g, '"');
}

function parseExplicitPortsFromText(text) {
  const ports = new Set();
  const addPort = (val) => {
    const p = Number(val);
    if (Number.isInteger(p) && p >= 1024 && p < 49152) {
      ports.add(p);
    }
  };

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || /^rem\s/i.test(trimmed)) continue;

    // 1. CLI / PowerShell array / config assignment server-bind port declarations
    // Strict prefix prevents matching `--upstream-port`, `--embedding-port`, etc.
    for (const m of trimmed.matchAll(/(?:^|[\s,'"(])(?:--listen-port|--port|-port\b|\blisten_port\b|"port"|'port'|\bport\b)\s*(?:['"]?\s*,\s*['"]?|['"]?\s*[=:]\s*['"]?|\s+)(?:int\(.*?,?\s*["']?)?(\d{4,5})\b/gi)) {
      const fullMatch = m[0];
      const prefixStart = Math.max(0, (m.index ?? 0) - 18);
      const before = trimmed.slice(prefixStart, m.index ?? 0);
      if (/(?:upstream|embedding|remote|hub|agentmem|backend|fallback|smart)[-_]?$/i.test(before)) continue;
      if (/upstream[-_]port/i.test(fullMatch)) continue;
      addPort(m[1]);
    }

    // 2. Self-ping / Test-*Up URLs (skip individual URLs tagged as upstream/client URLs)
    if (/(?:pingurl|health|test-.*ready|test-.*up|listen\s*=)/i.test(trimmed)) {
      for (const m of trimmed.matchAll(/https?:\/\/(?:127\.0\.0\.1|localhost|\$host|\$\{host\}):(\d{4,5})/gi)) {
        const prefixStart = Math.max(0, (m.index ?? 0) - 36);
        const before = trimmed.slice(prefixStart, m.index ?? 0);
        if (UPSTREAM_CONTEXT_RE.test(before)) continue;
        addPort(m[1]);
      }
    }
  }

  return ports;
}

function extractLogPathsFromText(text, baseDir) {
  const logs = new Set();
  const addLog = (candidate) => {
    if (!candidate) return;
    let p = candidate.trim().replace(/^["']|["']$/g, '');
    if (/\$|\$\(|%/.test(p)) return;
    if (!/^[A-Za-z]:\\/.test(p) && baseDir && /\.(log|out|err)$/i.test(p)) {
      p = path.join(baseDir, p);
    }
    if (/^[A-Za-z]:\\/.test(p) && /\.(log|out|err)$/i.test(p)) {
      logs.add(p);
    }
  };

  for (const m of text.matchAll(/(?:--log-file|-RedirectStandardOutput|-RedirectStandardError)(?:['"]?\s*,\s*['"]?|\s+["']?)([A-Za-z]:[^"'\r\n]+?\.(?:log|out|err))/gi)) {
    addLog(m[1]);
  }
  for (const m of text.matchAll(/>>\s*["']?([A-Za-z]:[^"'\r\n]+?\.(?:log|out|err))/gi)) {
    addLog(m[1]);
  }
  for (const m of text.matchAll(/LOG_FILE\s*=\s*(?:BASE_DIR|ROOT|Path\(__file__\)\.resolve\(\)\.parent)\s*\/\s*["']([^"']+\.(?:log|out|err))["']/gi)) {
    addLog(m[1]);
  }
  for (const m of text.matchAll(/\$(?:logFile|errFile|outLog|errLog)\s*=\s*(?:Join-Path\s+\$(?:PSScriptRoot|baseDir|d|logDir)\s+)?["']([^"']+\.(?:log|out|err))["']/gi)) {
    addLog(m[1]);
  }
  return logs;
}

/**
 * Recursively extracts referenced script filenames, parent/file pairs, explicit server ports,
 * config filenames, and candidate log paths up to depth 3 (cycle-safe, max 64 KB per file).
 */
export function extractScriptContext(command, { maxDepth = 3 } = {}) {
  const scriptFiles = new Set();
  const scriptDirPairs = new Set();
  const explicitPorts = new Set();
  const logPaths = new Set();
  const visited = new Set();
  const textParts = [];

  const scanText = (rawText, baseDir, depth) => {
    const text = normalizeScriptText(rawText);
    textParts.push(text.toLowerCase());

    for (const p of parseExplicitPortsFromText(text)) explicitPorts.add(p);
    for (const lp of extractLogPathsFromText(text, baseDir)) logPaths.add(lp);

    // Collect full path references to extract both unique filenames and parent/file pairs
    const pathMatches = [...text.matchAll(/([A-Za-z]:[\\/][^"'\r\n<>|*?,;]+?\.(?:vbs|ps1|cmd|bat|pyw|py|mjs|js|json|toml|yaml|yml))/gi)];
    for (const m of pathMatches) {
      const refPath = m[1].trim().replace(/\//g, path.sep);
      const fname = path.basename(refPath).toLowerCase();
      const parent = path.basename(path.dirname(refPath)).toLowerCase();

      if (fname && !GENERIC_BINS.has(fname) && fname.length >= 4) {
        scriptFiles.add(fname);
      }
      if (parent && parent.length >= 3 && fname && !/^(scripts|bin|src|lib|windows|system32|users)$/.test(parent)) {
        scriptDirPairs.add(`${parent}\\${fname}`);
        scriptDirPairs.add(`${parent}/${fname}`);
      }

      // Recurse into local launcher scripts
      if (depth < maxDepth && /\.(?:vbs|ps1|cmd|bat|pyw|py)$/i.test(refPath)) {
        const key = refPath.toLowerCase();
        if (!visited.has(key)) {
          visited.add(key);
          try {
            if (fs.existsSync(refPath)) {
              const st = fs.statSync(refPath);
              if (st.isFile() && st.size <= 64 * 1024) {
                const body = fs.readFileSync(refPath, 'utf8');
                scanText(body, path.dirname(refPath), depth + 1);
              }
            }
          } catch {
            // unreadable file
          }
        }
      }
    }

    // Also handle bare PowerShell Join-Path references like `Join-Path $PSScriptRoot 'start-x.ps1'` or `cohere_asr_gateway.py`
    if (baseDir && depth < maxDepth) {
      for (const m of text.matchAll(/(?:Join-Path\s+\$[A-Za-z0-9_]+\s+['"]|&\s+['"]|\.\s+['"])([^'"]+\.(?:vbs|ps1|cmd|bat|pyw|py|mjs|json))['"]/gi)) {
        const rel = m[1].trim().replace(/\//g, path.sep);
        const full = /^[A-Za-z]:\\/.test(rel) ? rel : path.join(baseDir, rel);
        const fname = path.basename(full).toLowerCase();
        const parent = path.basename(path.dirname(full)).toLowerCase();
        if (fname && !GENERIC_BINS.has(fname) && fname.length >= 4) scriptFiles.add(fname);
        if (parent && parent.length >= 3 && fname && !/^(scripts|bin|src|lib|windows|system32|users)$/.test(parent)) {
          scriptDirPairs.add(`${parent}\\${fname}`);
          scriptDirPairs.add(`${parent}/${fname}`);
        }
        const key = full.toLowerCase();
        if (!visited.has(key) && /\.(?:vbs|ps1|cmd|bat|pyw|py)$/i.test(full)) {
          visited.add(key);
          try {
            if (fs.existsSync(full)) {
              const st = fs.statSync(full);
              if (st.isFile() && st.size <= 64 * 1024) {
                scanText(fs.readFileSync(full, 'utf8'), path.dirname(full), depth + 1);
              }
            }
          } catch {
            // ignore
          }
        }
      }
    }
  };

  if (command) {
    scanText(command, '', 0);
  }

  return {
    text: textParts.join('\n'),
    scriptFiles,
    scriptDirPairs,
    explicitPorts,
    logPaths: [...logPaths],
  };
}

function hasPathBoundaryToken(haystack, token) {
  if (!haystack || !token) return false;
  const re = new RegExp(`(?:^|[\\\\/"'\\s=,])${escapeRegExp(token)}(?:$|["'\\s,;])`, 'i');
  return re.test(haystack);
}

/**
 * Matches a task/startup command context against live TCP listeners strictly using:
 * 1) Explicit server-bind ports (excluding upstream client URLs)
 * 2) Exact parent-dir/filename pairs with path boundary check
 * 3) Unique script/config filenames with strict path boundary check
 */
export function matchPortHints(command, listeners, { isDisabled = false, claimedPorts = null, precomputedCtx = null } = {}) {
  const matched = [];
  if (!command || isDisabled) return matched;
  const ctx = precomputedCtx || extractScriptContext(command);

  for (const l of listeners) {
    if (claimedPorts && claimedPorts.has(l.port)) continue;
    const lCmd = String(l.command || '').toLowerCase();
    const lCmdNorm = lCmd.replace(/\//g, '\\');

    // 1. Exact explicit server-bind port
    if (ctx.explicitPorts.has(l.port)) {
      matched.push(l);
      continue;
    }

    // 2. Exact parentDir/filename pair (prevents generic `gateway.py` or `server.mjs` collisions)
    let pairHit = false;
    for (const pair of ctx.scriptDirPairs) {
      const pairNorm = pair.replace(/\//g, '\\');
      if (hasPathBoundaryToken(lCmdNorm, pairNorm)) {
        pairHit = true;
        break;
      }
    }
    if (pairHit) {
      matched.push(l);
      continue;
    }

    // 3. Exact unique filename with strict path boundary (prevents `gateway.py` matching `voicebox_gateway.py`)
    let fileHit = false;
    for (const fname of ctx.scriptFiles) {
      if (hasPathBoundaryToken(lCmdNorm, fname)) {
        fileHit = true;
        break;
      }
    }
    if (fileHit) {
      matched.push(l);
    }
  }
  return matched;
}

function normalizeExeStem(stem) {
  return String(stem || '')
    .toLowerCase()
    .replace(/[-_](?:arm64|x64|x86|amd64|portable|setup|installer)$/i, '')
    .replace(/[-_]\d+\.\d+(?:\.\d+)*(?:[-_][a-z0-9]+)?$/i, '')
    .replace(/[-_](?:arm64|x64|x86|amd64|portable)$/i, '');
}

const PROBE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'

$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$bat = Get-CimInstance Win32_Battery | Select-Object -First 1
$disk = Get-PSDrive -Name C -PSProvider FileSystem | Select-Object -First 1

$ramTotalGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
$ramFreeGb = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
$ramUsedGb = [math]::Round($ramTotalGb - $ramFreeGb, 2)
$commitTotalGb = [math]::Round($os.TotalVirtualMemorySize / 1MB, 2)
$commitFreeGb = [math]::Round($os.FreeVirtualMemory / 1MB, 2)
$commitUsedGb = [math]::Round($commitTotalGb - $commitFreeGb, 2)
$uptimeHours = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 2)

$powerSource = 'AC'
$batteryPct = $null
if ($bat) {
  $batteryPct = [int]$bat.EstimatedChargeRemaining
  if ($bat.BatteryStatus -eq 1) { $powerSource = 'Battery' } else { $powerSource = 'AC' }
}

$nvidiaRaw = ''
$nv = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($nv) {
  $nvLines = & nvidia-smi --query-gpu=name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits 2>$null
  if ($nvLines) { $nvidiaRaw = ($nvLines -join "\`n") }
}

$allProcs = Get-Process | Select-Object Id, ProcessName, WorkingSet64, PrivateMemorySize64
$procById = @{}
$procsByName = @{}
foreach ($p in $allProcs) {
  $procById[[int]$p.Id] = $p
  $key = $p.ProcessName.ToLowerInvariant()
  if (-not $procsByName.ContainsKey($key)) { $procsByName[$key] = @() }
  $procsByName[$key] += $p
}

$cimProcs = @{}
Get-CimInstance Win32_Process | ForEach-Object {
  $cimProcs[[int]$_.ProcessId] = $_
}

# 1. Non-Microsoft Scheduled Tasks
$tasks = @()
Get-ScheduledTask | Where-Object {
  $_.TaskPath -notlike '\\Microsoft\\*' -and $_.TaskPath -notlike '\\SoftLanding\\*' -and $_.TaskName -ne 'CreateExplorerShellUnelevatedTask'
} | ForEach-Object {
  try {
    $info = Get-ScheduledTaskInfo -TaskName $_.TaskName -TaskPath $_.TaskPath -ErrorAction SilentlyContinue
    $trgs = ($_.Triggers | ForEach-Object {
      $n = $_.CimClass.CimClassName -replace 'MSFT_Task',''
      if ($_.Repetition -and $_.Repetition.Interval) { "$n($($_.Repetition.Interval))" } else { $n }
    }) -join ', '
    $act = ($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)".Trim() }) -join ' ; '
    $lastCode = 0L
    if ($info -and $null -ne $info.LastTaskResult) { $lastCode = [int64]$info.LastTaskResult }
    $tasks += [PSCustomObject]@{
      name = $_.TaskName
      taskPath = $_.TaskPath
      state = [string]$_.State
      runLevel = [string]$_.Principal.RunLevel
      trigger = $trgs
      command = $act
      lastResult = $lastCode
      lastRun = if ($info -and $info.LastRunTime -and $info.LastRunTime.Year -gt 2000) { $info.LastRunTime.ToString('o') } else { $null }
    }
  } catch { }
}

# 2. Startup Items (HKCU Run + Startup Folders + StartupApproved)
$saRun = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' -ErrorAction SilentlyContinue
$saFld = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' -ErrorAction SilentlyContinue
function Get-AppState($obj, $propName) {
  if (-not $obj) { return $true }
  $prop = $obj.PSObject.Properties[$propName]
  if (-not $prop -or -not $prop.Value) { return $true }
  $b = $prop.Value[0]
  return ($b -eq 2 -or $b -eq 6)
}

function Get-BaseStem($stem) {
  $s = $stem.ToLowerInvariant()
  $s = [regex]::Replace($s, '[-_](arm64|x64|x86|amd64|portable|setup|installer)$', '')
  $s = [regex]::Replace($s, '[-_]\\d+\\.\\d+(?:\\.\\d+)*(?:[-_][a-z0-9]+)?$', '')
  $s = [regex]::Replace($s, '[-_](arm64|x64|x86|amd64|portable)$', '')
  return $s
}

$genericHostStems = @('powershell','pwsh','cmd','wscript','cscript','python','pythonw','node','rundll32','mshta','java','javaw')
$startups = @()
$runKey = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue
if ($runKey) {
  $runKey.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
    $val = [string]$_.Value
    $exeMatches = [regex]::Matches($val, '([^\\\\/"]+)\\.exe', 'IgnoreCase')
    $exeStem = ''
    foreach ($em in $exeMatches) {
      $cand = $em.Groups[1].Value.ToLowerInvariant()
      if ($cand -notin $genericHostStems) { $exeStem = $cand; break }
    }
    $baseStem = if ($exeStem) { Get-BaseStem $exeStem } else { '' }
    $runningProcs = @()
    if ($exeStem -and $procsByName.ContainsKey($exeStem)) {
      $runningProcs = @($procsByName[$exeStem])
    } elseif ($baseStem -and ($baseStem -notin $genericHostStems) -and $procsByName.ContainsKey($baseStem)) {
      $runningProcs = @($procsByName[$baseStem])
    }
    $pids = @($runningProcs | ForEach-Object { [int]$_.Id })
    $ramMb = [math]::Round((($runningProcs | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
    $commitMb = [math]::Round((($runningProcs | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB, 1)
    $resolvedProcName = ''
    if ($runningProcs.Count -gt 0) {
      $pCandidate = $runningProcs[0].ProcessName.ToLowerInvariant()
      if ($pCandidate -notin $genericHostStems) { $resolvedProcName = $pCandidate }
    } elseif ($exeStem -and ($exeStem -notin $genericHostStems)) {
      $resolvedProcName = $exeStem
    }
    $startups += [PSCustomObject]@{
      name = $_.Name
      kind = 'registry-run'
      enabled = Get-AppState $saRun $_.Name
      command = $val
      processName = $resolvedProcName
      runningCount = @($runningProcs).Count
      pids = $pids
      ramMb = $ramMb
      commitMb = $commitMb
    }
  }
}

$wsh = New-Object -ComObject WScript.Shell
foreach ($sd in @("$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup")) {
  if (Test-Path $sd) {
    Get-ChildItem $sd -Force | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
      $cmd = $_.FullName
      if ($_.Extension -eq '.lnk') {
        $sc = $wsh.CreateShortcut($_.FullName)
        $cmd = "$($sc.TargetPath) $($sc.Arguments)".Trim()
      }
      $runningProcs = @()
      $needle = ''
      $scriptMatches = [regex]::Matches($cmd, '([^\\\\/"\\s]+\\.(ps1|py|pyw|mjs|js|vbs))', 'IgnoreCase')
      for ($mi = $scriptMatches.Count - 1; $mi -ge 0; $mi--) {
        $cand = $scriptMatches[$mi].Groups[1].Value
        if ($cand.ToLowerInvariant() -notin @('run-ps-hidden.vbs')) { $needle = $cand; break }
      }
      if (-not $needle) {
        $exeMatches = [regex]::Matches($cmd, '([^\\\\/"\\s]+\\.exe)', 'IgnoreCase')
        foreach ($em in $exeMatches) {
          $stem = [System.IO.Path]::GetFileNameWithoutExtension($em.Groups[1].Value).ToLowerInvariant()
          if ($stem -notin $genericHostStems) { $needle = $em.Groups[1].Value; break }
        }
      }
      if ($needle) {
        $hits = $cimProcs.Values | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
        foreach ($h in $hits) {
          $gp = $procById[[int]$h.ProcessId]
          if ($gp) { $runningProcs += $gp }
        }
      }
      $pids = @($runningProcs | ForEach-Object { [int]$_.Id })
      $ramMb = [math]::Round((($runningProcs | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
      $commitMb = [math]::Round((($runningProcs | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB, 1)
      $startups += [PSCustomObject]@{
        name = $_.Name
        kind = 'startup-folder'
        enabled = Get-AppState $saFld $_.Name
        command = $cmd
        processName = ''
        runningCount = @($runningProcs).Count
        pids = $pids
        ramMb = $ramMb
        commitMb = $commitMb
      }
    }
  }
}

# 3. Third-Party Running Windows Services (+ key Auto ones)
$services = @()
Get-CimInstance Win32_Service | Where-Object {
  $_.PathName -and $_.PathName -notmatch 'C:\\\\Windows\\\\(system32|System32|SysWOW64)|svchost\\.exe|lsass\\.exe' -and ($_.State -eq 'Running' -or $_.StartMode -eq 'Auto')
} | ForEach-Object {
  $gp = if ($_.ProcessId -gt 0) { $procById[[int]$_.ProcessId] } else { $null }
  $services += [PSCustomObject]@{
    name = $_.Name
    displayName = $_.DisplayName
    state = $_.State
    startMode = $_.StartMode
    pid = [int]$_.ProcessId
    ramMb = if ($gp) { [math]::Round($gp.WorkingSet64 / 1MB, 1) } else { 0 }
    commitMb = if ($gp) { [math]::Round($gp.PrivateMemorySize64 / 1MB, 1) } else { 0 }
    command = $_.PathName
  }
}

# 4. Active Local TCP Port Listeners (< 49152, non-system PID > 4)
$listeners = @()
$seenPorts = @{}
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {
  $_.LocalPort -lt 49152 -and $_.OwningProcess -gt 4
} | Sort-Object LocalPort | ForEach-Object {
  $k = "$($_.OwningProcess):$($_.LocalPort):$($_.LocalAddress)"
  if ($seenPorts.ContainsKey($k)) { return }
  $seenPorts[$k] = $true
  $cp = $cimProcs[[int]$_.OwningProcess]
  $gp = $procById[[int]$_.OwningProcess]
  $pName = if ($cp) { $cp.Name } elseif ($gp) { "$($gp.ProcessName).exe" } else { 'unknown' }
  if ($pName -in @('svchost.exe','lsass.exe','services.exe','wininit.exe','spoolsv.exe','vmms.exe','tailscaled.exe')) { return }
  $listeners += [PSCustomObject]@{
    port = [int]$_.LocalPort
    address = $_.LocalAddress
    pid = [int]$_.OwningProcess
    ppid = if ($cp) { [int]$cp.ParentProcessId } else { 0 }
    processName = $pName
    command = if ($cp -and $cp.CommandLine) { $cp.CommandLine } else { '' }
    ramMb = if ($gp) { [math]::Round($gp.WorkingSet64 / 1MB, 1) } else { 0 }
    commitMb = if ($gp) { [math]::Round($gp.PrivateMemorySize64 / 1MB, 1) } else { 0 }
  }
}

# 5. Basalt + WSL summary
$basaltStats = @()
$allProcs | Where-Object { $_.ProcessName -eq 'basalt' } | ForEach-Object {
  $cp = $cimProcs[[int]$_.Id]
  $basaltStats += [PSCustomObject]@{
    pid = [int]$_.Id
    ppid = if ($cp) { [int]$cp.ParentProcessId } else { 0 }
    ramMb = [math]::Round($_.WorkingSet64 / 1MB, 1)
    commitMb = [math]::Round($_.PrivateMemorySize64 / 1MB, 1)
    command = if ($cp -and $cp.CommandLine) { $cp.CommandLine } else { '' }
  }
}

# 6. Process tree table for accurate parent/child RAM aggregation in Node
$procTable = @()
foreach ($p in $allProcs) {
  $cp = $cimProcs[[int]$p.Id]
  $procTable += [PSCustomObject]@{
    pid = [int]$p.Id
    ppid = if ($cp) { [int]$cp.ParentProcessId } else { 0 }
    name = $p.ProcessName
    ramMb = [math]::Round($p.WorkingSet64 / 1MB, 1)
    commitMb = [math]::Round($p.PrivateMemorySize64 / 1MB, 1)
  }
}

$wslProc = $allProcs | Where-Object { $_.ProcessName -eq 'vmmemWSL' } | Select-Object -First 1
$wslInfo = $null
if (Get-Command wsl -ErrorAction SilentlyContinue) {
  $wslLines = (wsl -l -v 2>$null | ForEach-Object { ($_ -replace "\`0",'').Trim() }) | Where-Object { $_ -match 'Running|Stopped' }
  $wslInfo = [PSCustomObject]@{
    running = ($null -ne $wslProc)
    ramMb = if ($wslProc) { [math]::Round($wslProc.WorkingSet64 / 1MB, 1) } else { 0 }
    commitMb = if ($wslProc) { [math]::Round($wslProc.PrivateMemorySize64 / 1MB, 1) } else { 0 }
    distros = @($wslLines)
  }
}

$payload = [PSCustomObject]@{
  system = [PSCustomObject]@{
    hostname = $cs.Name
    os = "$($os.Caption) ($($os.OSArchitecture))"
    cpuName = 'CPU'
    cpuLoadPct = 0
    ramUsedGb = $ramUsedGb
    ramTotalGb = $ramTotalGb
    commitUsedGb = $commitUsedGb
    commitTotalGb = $commitTotalGb
    nvidiaRaw = $nvidiaRaw
    powerSource = $powerSource
    batteryPct = $batteryPct
    diskUsedGb = if ($disk) { [math]::Round($disk.Used / 1GB, 1) } else { 0 }
    diskTotalGb = if ($disk) { [math]::Round(($disk.Used + $disk.Free) / 1GB, 1) } else { 0 }
    uptimeHours = $uptimeHours
  }
  tasks = $tasks
  startups = $startups
  services = $services
  listeners = $listeners
  basaltStats = $basaltStats
  procTable = $procTable
  wsl = $wslInfo
}
$payload | ConvertTo-Json -Depth 5 -Compress
`;

function buildProcIndex(procTable) {
  const byPid = new Map();
  const childrenByPpid = new Map();
  for (const p of procTable || []) {
    const pid = Number(p.pid);
    const ppid = Number(p.ppid || 0);
    byPid.set(pid, p);
    if (ppid > 0) {
      if (!childrenByPpid.has(ppid)) childrenByPpid.set(ppid, []);
      childrenByPpid.get(ppid).push(p);
    }
  }
  return { byPid, childrenByPpid };
}

function getTreeDescendants(rootPids, childrenByPpid, maxDepth = 4) {
  const visited = new Set();
  const queue = rootPids.map((pid) => ({ pid: Number(pid), depth: 0 })).filter((x) => x.pid > 0);
  while (queue.length > 0) {
    const { pid, depth } = queue.shift();
    if (visited.has(pid)) continue;
    visited.add(pid);
    if (depth >= maxDepth) continue;
    const kids = childrenByPpid.get(pid) || [];
    for (const k of kids) {
      if (!visited.has(Number(k.pid))) {
        queue.push({ pid: Number(k.pid), depth: depth + 1 });
      }
    }
  }
  return visited;
}

/**
 * Pure snapshot correlator that maps raw Windows probe data + health endpoint metadata
 * into clean, deduplicated DockShift inventory items with accurate 1:1 VRAM/RAM attribution.
 */
export function correlateWindowsSnapshot(raw, healthByPort = new Map(), { contextLoader = extractScriptContext } = {}) {
  const listeners = Array.isArray(raw.listeners) ? raw.listeners : [];
  const basaltStats = Array.isArray(raw.basaltStats) ? raw.basaltStats : [];
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const startups = Array.isArray(raw.startups) ? raw.startups : [];
  const services = Array.isArray(raw.services) ? raw.services : [];
  const procTable = Array.isArray(raw.procTable) ? raw.procTable : [];
  const { byPid, childrenByPpid } = buildProcIndex(procTable);

  // Parse GPU + optional NPU metrics
  const { gpu, npu } = parseNvidiaSmiRows(raw.system?.nvidiaRaw || '');
  const system = {
    hostname: raw.system?.hostname || 'LOCAL-HOST',
    os: raw.system?.os || 'Windows',
    cpuName: raw.system?.cpuName || 'CPU',
    cpuLoadPct: Number(raw.system?.cpuLoadPct || 0),
    ramUsedGb: Number(raw.system?.ramUsedGb || 0),
    ramTotalGb: Number(raw.system?.ramTotalGb || 0),
    commitUsedGb: Number(raw.system?.commitUsedGb || 0),
    commitTotalGb: Number(raw.system?.commitTotalGb || 0),
    gpuName: gpu?.name || raw.system?.gpuName || '',
    gpuUtilPct: gpu?.utilPct ?? raw.system?.gpuUtilPct ?? null,
    gpuMemUtilPct: gpu?.memUtilPct ?? raw.system?.gpuMemUtilPct ?? null,
    vramUsedMb: gpu?.vramUsedMb ?? Number(raw.system?.vramUsedMb || 0),
    vramTotalMb: gpu?.vramTotalMb ?? Number(raw.system?.vramTotalMb || 0),
    gpuTempC: gpu?.tempC ?? raw.system?.gpuTempC ?? null,
    gpuPowerW: gpu?.powerW ?? raw.system?.gpuPowerW ?? null,
    npu: npu || raw.system?.npu || null,
    powerSource: raw.system?.powerSource || 'AC',
    batteryPct: raw.system?.batteryPct ?? null,
    diskUsedGb: Number(raw.system?.diskUsedGb || 0),
    diskTotalGb: Number(raw.system?.diskTotalGb || 0),
    uptimeHours: Number(raw.system?.uptimeHours || 0),
  };

  // Index basalt processes by pid and by parent pid for exact 1:1 attribution
  const basaltByPid = new Map();
  const basaltByPpid = new Map();
  for (const b of basaltStats) {
    basaltByPid.set(Number(b.pid), b);
    if (b.ppid > 0) basaltByPpid.set(Number(b.ppid), b);
  }

  const findBasaltForListener = (listener) => {
    const pid = Number(listener.pid);
    const ppid = Number(listener.ppid || 0);
    // Case A: listener PID directly spawned basalt.exe
    if (basaltByPpid.has(pid)) return basaltByPpid.get(pid);
    // Case B: listener PID's parent (or grandparent) is basalt.exe (e.g., basalt.exe -> .venv/python.exe -> cpython/python.exe)
    let cur = byPid.get(pid);
    let hop = 0;
    while (cur && hop < 4) {
      const parentId = Number(cur.ppid || 0);
      if (parentId > 0 && basaltByPid.has(parentId)) {
        return basaltByPid.get(parentId);
      }
      cur = byPid.get(parentId);
      hop++;
    }
    if (ppid > 0 && basaltByPid.has(ppid)) return basaltByPid.get(ppid);
    // Case C: command line references exact config filename matching basaltStats (path-boundary checked)
    const lCmd = String(listener.command || '').toLowerCase();
    for (const b of basaltStats) {
      const bCmd = String(b.command || '').toLowerCase();
      const cfgMatch = bCmd.match(/([a-z0-9._-]+\.json)/i);
      if (cfgMatch && hasPathBoundaryToken(lCmd, cfgMatch[1].toLowerCase())) {
        return b;
      }
    }
    return null;
  };

  const items = [];
  const claimedPorts = new Set();
  const claimedBasaltPids = new Set();
  const loadedBasaltItems = [];
  const totalNonDesktopVramMb = system.vramUsedMb > 4500 ? Math.max(0, system.vramUsedMb - 3100) : 0;

  const enrichHealthAndGateway = (ports, itemState) => {
    for (const port of ports) {
      const h = healthByPort.get(port);
      if (!h) continue;
      if (!itemState.healthMeta) {
        itemState.healthMeta = h;
      }
      if (h.healthState === 'degraded') {
        itemState.healthState = 'degraded';
        itemState.healthDetail = h.healthDetail;
      } else if (!itemState.healthState) {
        itemState.healthState = 'ok';
      }

      if (h.service === 'basalt') {
        itemState.supportsUnload = true;
        itemState.unloadPort = port;
        itemState.modelName = h.model || itemState.modelName;
        if (h.loaded === true) itemState.modelLoaded = true;
      }

      if (h.on_demand === true) {
        itemState.supportsSleepWake = true;
        itemState.gatewayPort = port;
        itemState.gatewayState = h.backend_state || 'sleeping';
        itemState.modelName = h.model || itemState.modelName;
        if (typeof h.vram_mib === 'number' && h.vram_mib > 0) {
          itemState.vramMb = Math.max(itemState.vramMb, Math.round(h.vram_mib));
        }
      }
    }
  };

  // Pre-group listeners by PID so claiming one port of a multi-port daemon (e.g., Voicebox 17493+17494) claims its siblings cleanly
  const listenersByPid = new Map();
  for (const l of listeners) {
    if (!listenersByPid.has(l.pid)) listenersByPid.set(l.pid, []);
    listenersByPid.get(l.pid).push(l);
  }

  // 1. Scheduled Tasks
  for (const t of tasks) {
    const isDisabled = t.state === 'Disabled';
    const ctx = isDisabled ? { text: '', scriptFiles: new Set(), scriptDirPairs: new Set(), explicitPorts: new Set(), logPaths: [] } : contextLoader(t.command);
    let correlated = matchPortHints(t.command, listeners, { isDisabled, claimedPorts, precomputedCtx: ctx });

    // Include sibling ports belonging to the same PID (e.g., Voicebox 17493 loopback + 17494 LAN, or dual-bound 127.0.0.1 + 0.0.0.0)
    const expanded = [];
    const seenExp = new Set();
    for (const c of correlated) {
      for (const sib of listenersByPid.get(c.pid) || [c]) {
        const expKey = `${sib.port}:${sib.address || '127.0.0.1'}`;
        if (!claimedPorts.has(sib.port) && !seenExp.has(expKey)) {
          seenExp.add(expKey);
          expanded.push(sib);
        }
      }
    }
    correlated = expanded;

    // Fallback model-token correlation for Basalt tasks whose cmd wasn't matched directly
    if (!isDisabled && /basalt|llm|vlm|inference|model/i.test(`${t.name} ${t.command || ''}`)) {
      const taskText = `${t.name} ${t.command || ''} ${ctx.text}`.toLowerCase();
      for (const [port, h] of healthByPort.entries()) {
        if (claimedPorts.has(port) || h.service !== 'basalt') continue;
        const modelTokens = String(h.model || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((tok) => tok.length >= 4 && !/^(nvfp4|fp16|bf16|gguf|model|chat|instruct|base|30b|35b|a3b)$/.test(tok));
        if (modelTokens.length > 0 && modelTokens.some((tok) => taskText.includes(tok))) {
          const hit = listeners.find((l) => l.port === port);
          if (hit && !seenExp.has(hit.port)) {
            seenExp.add(hit.port);
            correlated.push(hit);
          }
        }
      }
    }

    const ports = [];
    const pids = [];
    const listenAddresses = {};
    let ramMb = 0;
    let commitMb = 0;
    const countedPids = new Set();
    let matchedBasalt = null;

    for (const c of correlated) {
      claimedPorts.add(c.port);
      if (!ports.includes(c.port)) ports.push(c.port);
      recordListenAddress(listenAddresses, c.port, c.address);
      if (!pids.includes(c.pid)) pids.push(c.pid);

      if (!countedPids.has(c.pid)) {
        // Sum process + descendants (for multi-process Python/Node trees) without double-counting
        const tree = byPid.size > 0 ? getTreeDescendants([c.pid], childrenByPpid, 3) : new Set([c.pid]);
        let addedFromTree = false;
        for (const tp of tree) {
          if (countedPids.has(tp)) continue;
          const proc = byPid.get(tp);
          if (proc) {
            countedPids.add(tp);
            ramMb += Number(proc.ramMb || 0);
            commitMb += Number(proc.commitMb || 0);
            addedFromTree = true;
          }
        }
        if (!addedFromTree) {
          countedPids.add(c.pid);
          ramMb += Number(c.ramMb || 0);
          commitMb += Number(c.commitMb || 0);
        }
      }

      const bHit = findBasaltForListener(c);
      if (bHit && !claimedBasaltPids.has(Number(bHit.pid))) {
        matchedBasalt = bHit;
        claimedBasaltPids.add(Number(bHit.pid));
        if (!countedPids.has(Number(bHit.pid))) {
          countedPids.add(Number(bHit.pid));
          ramMb += Number(bHit.ramMb || 0);
          commitMb += Number(bHit.commitMb || 0);
        }
      }
    }

    const metaState = {
      supportsUnload: false,
      unloadPort: null,
      modelLoaded: false,
      modelName: null,
      supportsSleepWake: false,
      gatewayPort: null,
      gatewayState: null,
      healthMeta: null,
      healthState: null,
      healthDetail: null,
      vramMb: 0,
    };
    enrichHealthAndGateway(ports, metaState);

    const disabled = t.state === 'Disabled';
    const isRunning = t.state === 'Running' || correlated.length > 0;
    const isError =
      t.lastResult === 78 ||
      (t.lastResult !== 0 &&
        t.lastResult !== 267009 &&
        t.lastResult !== 267011 &&
        t.lastResult !== 267014 &&
        t.lastResult !== 267045 &&
        t.lastResult !== 2147946720 &&
        t.lastResult !== 1073807364);

    let status = 'stopped';
    if (disabled) status = 'disabled';
    else if (metaState.supportsSleepWake && metaState.gatewayState === 'sleeping') status = 'standby';
    else if (metaState.supportsUnload && !metaState.modelLoaded && isRunning) status = 'standby';
    else if (isRunning) status = 'running';
    else if (t.state === 'Ready') status = 'scheduled';

    const base = {
      id: `task:${t.taskPath}${t.name}`,
      rawName: t.name,
      taskPath: t.taskPath,
      name: t.name,
      displayName: metaState.modelName ? `${t.name} (${metaState.modelName})` : t.name,
      sourceType: 'task',
      status,
      health: isError ? 'error' : metaState.healthState === 'degraded' ? 'warning' : 'ok',
      healthState: metaState.healthState || (isError ? 'error' : 'ok'),
      healthDetail: metaState.healthDetail,
      healthMeta: metaState.healthMeta || null,
      lastExitCode: t.lastResult,
      lastRun: t.lastRun,
      isActive: !disabled && (isRunning || t.state === 'Ready'),
      enabledAtBoot: !disabled,
      supportsUnload: metaState.supportsUnload,
      modelLoaded: metaState.modelLoaded,
      modelName: metaState.modelName,
      unloadPort: metaState.unloadPort,
      supportsSleepWake: metaState.supportsSleepWake,
      gatewayPort: metaState.gatewayPort,
      gatewayState: metaState.gatewayState,
      requiresAdmin: t.runLevel === 'Highest',
      ramMb: Math.round(ramMb),
      commitMb: Math.round(commitMb),
      vramMb: Math.round(metaState.vramMb),
      ports: ports.sort((a, b) => a - b),
      listenAddresses,
      pids,
      logPaths: ctx.logPaths,
      trigger: t.trigger || 'Scheduled Task',
      command: t.command,
      _basaltCommitMb: matchedBasalt ? Number(matchedBasalt.commitMb || 0) : commitMb,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);

    if (metaState.supportsUnload && metaState.modelLoaded) {
      loadedBasaltItems.push(base);
    }
  }

  // Fallback: if exactly 1 loaded basalt process exists unclaimed and 1 loaded basalt item exists, attribute it
  const unclaimedHeavyBasalt = basaltStats
    .filter((b) => !claimedBasaltPids.has(Number(b.pid)))
    .sort((a, b) => Number(b.commitMb || 0) - Number(a.commitMb || 0));
  if (unclaimedHeavyBasalt.length > 0 && loadedBasaltItems.length === 1) {
    const hb = unclaimedHeavyBasalt[0];
    if (hb.commitMb >= 4000) {
      loadedBasaltItems[0].ramMb += Math.round(hb.ramMb || 0);
      loadedBasaltItems[0].commitMb += Math.round(hb.commitMb || 0);
      loadedBasaltItems[0]._basaltCommitMb = Math.round(hb.commitMb || 0);
      claimedBasaltPids.add(Number(hb.pid));
    }
  }

  // Distribute non-desktop VRAM proportionally ONLY across loaded Basalt engines
  if (loadedBasaltItems.length > 0 && totalNonDesktopVramMb > 0) {
    const totalCommit = loadedBasaltItems.reduce((acc, it) => acc + Math.max(1, it._basaltCommitMb || it.commitMb || 1), 0);
    for (const it of loadedBasaltItems) {
      const share = Math.max(1, it._basaltCommitMb || it.commitMb || 1) / totalCommit;
      it.vramMb = Math.round(totalNonDesktopVramMb * share);
    }
  }
  for (const it of items) delete it._basaltCommitMb;

  // 2. WSL2 Virtual Machine
  if (raw.wsl && Array.isArray(raw.wsl.distros) && raw.wsl.distros.length > 0) {
    const wslListeners = listeners.filter((l) => /wslrelay/i.test(l.processName));
    const listenAddresses = {};
    const wslPorts = [];
    for (const wl of wslListeners) {
      claimedPorts.add(wl.port);
      if (!wslPorts.includes(wl.port)) wslPorts.push(wl.port);
      recordListenAddress(listenAddresses, wl.port, wl.address);
    }
    const base = {
      id: 'wsl:vm',
      rawName: 'vmmemWSL',
      name: 'WSL2 Subsystem',
      displayName: `WSL2 (${raw.wsl.distros.map((d) => d.replace(/^\*\s*/, '').split(/\s+/)[0]).join(', ')})`,
      sourceType: 'wsl',
      status: raw.wsl.running ? 'running' : 'stopped',
      health: 'ok',
      healthState: 'ok',
      healthDetail: null,
      healthMeta: null,
      isActive: Boolean(raw.wsl.running),
      enabledAtBoot: false,
      supportsUnload: false,
      supportsSleepWake: false,
      requiresAdmin: false,
      ramMb: Math.round(raw.wsl.ramMb || 0),
      commitMb: Math.round(raw.wsl.commitMb || 0),
      vramMb: 0,
      ports: wslPorts.sort((a, b) => a - b),
      listenAddresses,
      pids: [],
      logPaths: [],
      trigger: 'On-Demand Linux VM',
      command: raw.wsl.distros.join(' | '),
    };
    base.category = 'virtualization';
    base.protected = false;
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 3. Startup Apps (absorb matching listeners via normalized portable exe stem too)
  for (const s of startups) {
    const ctx = contextLoader(s.command);
    const startupPids = new Set((s.pids || []).map(Number).filter((n) => n > 0));
    const rawStemMatch = String(s.command || '').match(/([^\\/"]+)\.exe/i);
    const candidateStem = normalizeExeStem(s.processName || rawStemMatch?.[1] || '');
    const baseStem = GENERIC_HOST_STEMS.has(candidateStem) ? '' : candidateStem;
    const safeProcessName =
      s.processName && !GENERIC_HOST_STEMS.has(String(s.processName).toLowerCase()) ? s.processName : '';

    const correlated = matchPortHints(s.command, listeners, { isDisabled: !s.enabled && Number(s.runningCount || 0) === 0, claimedPorts, precomputedCtx: ctx });
    for (const l of listeners) {
      if (claimedPorts.has(l.port)) continue;
      const lStem = normalizeExeStem(String(l.processName || '').replace(/\.exe$/i, ''));
      if (startupPids.has(l.pid) || (baseStem && baseStem.length >= 4 && !GENERIC_HOST_STEMS.has(lStem) && lStem === baseStem)) {
        if (!correlated.includes(l)) correlated.push(l);
      }
    }

    const listenAddresses = {};
    const ports = [];
    for (const c of correlated) {
      claimedPorts.add(c.port);
      if (!ports.includes(c.port)) ports.push(c.port);
      recordListenAddress(listenAddresses, c.port, c.address);
      startupPids.add(c.pid);
    }

    const isRunning = Number(s.runningCount || 0) > 0 || Number(s.ramMb || 0) > 0 || correlated.length > 0;
    ports.sort((a, b) => a - b);
    const metaState = {
      supportsUnload: false,
      unloadPort: null,
      modelLoaded: false,
      modelName: null,
      supportsSleepWake: false,
      gatewayPort: null,
      gatewayState: null,
      healthMeta: null,
      healthState: null,
      healthDetail: null,
      vramMb: 0,
    };
    enrichHealthAndGateway(ports, metaState);

    const base = {
      id: `startup:${s.kind}:${s.name}`,
      rawName: s.name,
      startupKind: s.kind,
      name: s.name,
      displayName: s.name.replace(/\.lnk$/i, ''),
      sourceType: 'startup',
      status: isRunning ? 'running' : s.enabled ? 'stopped' : 'disabled',
      health: metaState.healthState === 'degraded' ? 'warning' : 'ok',
      healthState: metaState.healthState || 'ok',
      healthDetail: metaState.healthDetail,
      healthMeta: metaState.healthMeta || null,
      isActive: isRunning || Boolean(s.enabled),
      enabledAtBoot: Boolean(s.enabled),
      supportsUnload: false,
      supportsSleepWake: false,
      requiresAdmin: false,
      ramMb: Math.round(s.ramMb || 0),
      commitMb: Math.round(s.commitMb || 0),
      vramMb: 0,
      ports,
      listenAddresses,
      pids: [...startupPids],
      logPaths: ctx.logPaths,
      processName: safeProcessName,
      trigger: s.kind === 'startup-folder' ? 'Startup Folder' : 'Registry Run',
      command: s.command,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 4. Third-party Windows Services (+ same-prefix host listener dedup, e.g., ComputerMirrorService -> ComputerMirrorHost)
  for (const sv of services) {
    const svPrefix = String(sv.name || '').replace(/service$/i, '').toLowerCase();
    const correlated = listeners.filter((l) => {
      if (claimedPorts.has(l.port)) return false;
      if (l.pid === sv.pid && sv.pid > 0) return true;
      if (svPrefix.length >= 6 && String(l.processName || '').toLowerCase().startsWith(svPrefix)) {
        return true;
      }
      return false;
    });
    const listenAddresses = {};
    const svPorts = [];
    for (const c of correlated) {
      claimedPorts.add(c.port);
      if (!svPorts.includes(c.port)) svPorts.push(c.port);
      recordListenAddress(listenAddresses, c.port, c.address);
    }
    const isRunning = sv.state === 'Running';
    const base = {
      id: `service:${sv.name}`,
      rawName: sv.name,
      name: sv.name,
      displayName: sv.displayName || sv.name,
      sourceType: 'service',
      status: isRunning ? 'running' : 'stopped',
      health: /nossvc|wizvera/i.test(sv.name) && isRunning ? 'warning' : 'ok',
      healthState: /nossvc|wizvera/i.test(sv.name) && isRunning ? 'warning' : 'ok',
      healthDetail: null,
      healthMeta: null,
      isActive: isRunning,
      enabledAtBoot: sv.startMode === 'Auto',
      supportsUnload: false,
      supportsSleepWake: false,
      requiresAdmin: true,
      ramMb: Math.round(sv.ramMb || 0),
      commitMb: Math.round(sv.commitMb || 0),
      vramMb: 0,
      ports: svPorts.sort((a, b) => a - b),
      listenAddresses,
      pids: sv.pid > 0 ? [sv.pid] : [],
      logPaths: [],
      trigger: `Windows Service (${sv.startMode})`,
      command: sv.command,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 5. Remaining unclaimed active local port listeners
  const listenerByPid = new Map();
  for (const l of listeners) {
    if (claimedPorts.has(l.port)) continue;
    if (!listenerByPid.has(l.pid)) {
      const listenAddresses = {};
      recordListenAddress(listenAddresses, l.port, l.address);
      listenerByPid.set(l.pid, { ...l, ports: [l.port], listenAddresses });
    } else {
      const grp = listenerByPid.get(l.pid);
      if (!grp.ports.includes(l.port)) grp.ports.push(l.port);
      recordListenAddress(grp.listenAddresses, l.port, l.address);
    }
  }
  for (const l of listenerByPid.values()) {
    const labelMatch = (l.command || '').match(/([^\\/"]+\.(?:py|mjs|js|exe))/i);
    const friendly =
      labelMatch && !/^(python|pythonw|node|cmd|powershell)\.exe$/i.test(labelMatch[1])
        ? `${l.processName.replace(/\.exe$/i, '')} · ${labelMatch[1]}`
        : `${l.processName.replace(/\.exe$/i, '')} (:${l.ports[0]})`;

    const ports = l.ports.sort((a, b) => a - b);
    const metaState = {
      supportsUnload: false,
      unloadPort: null,
      modelLoaded: false,
      modelName: null,
      supportsSleepWake: false,
      gatewayPort: null,
      gatewayState: null,
      healthMeta: null,
      healthState: null,
      healthDetail: null,
      vramMb: 0,
    };
    enrichHealthAndGateway(ports, metaState);

    const ctx = contextLoader(l.command || '');
    const isSecWarn = /nosstarter|delfino/i.test(l.processName);

    const base = {
      id: `listener:${l.pid}:${ports[0]}`,
      rawName: l.processName,
      name: friendly,
      displayName: metaState.modelName ? `${friendly} (${metaState.modelName})` : friendly,
      sourceType: 'listener',
      status: metaState.supportsSleepWake && metaState.gatewayState === 'sleeping' ? 'standby' : 'running',
      health: isSecWarn || metaState.healthState === 'degraded' ? 'warning' : 'ok',
      healthState: metaState.healthState || (isSecWarn ? 'warning' : 'ok'),
      healthDetail: metaState.healthDetail,
      healthMeta: metaState.healthMeta || null,
      isActive: true,
      enabledAtBoot: false,
      supportsUnload: metaState.supportsUnload,
      modelLoaded: metaState.modelLoaded,
      modelName: metaState.modelName,
      unloadPort: metaState.unloadPort,
      supportsSleepWake: metaState.supportsSleepWake,
      gatewayPort: metaState.gatewayPort,
      gatewayState: metaState.gatewayState,
      requiresAdmin: !l.command,
      ramMb: Math.round(l.ramMb || 0),
      commitMb: Math.round(l.commitMb || 0),
      vramMb: Math.round(metaState.vramMb),
      ports,
      listenAddresses: l.listenAddresses,
      pids: [l.pid],
      logPaths: ctx.logPaths,
      trigger: `Port Listener (${ports.map((p) => `:${p}`).join(', ')})`,
      command: l.command || `<elevated process: ${l.processName}>`,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  return {
    mode: 'live',
    capturedAt: new Date().toISOString(),
    system,
    items,
    listeners,
  };
}

export async function probeWindowsHost({ selfPort = 4747 } = {}) {
  const { stdout } = await runPowerShell(PROBE_SCRIPT, { timeoutMs: 25000 });
  if (!stdout) {
    throw new Error('Windows probe returned empty output');
  }
  const raw = JSON.parse(stdout);
  const listeners = Array.isArray(raw.listeners) ? raw.listeners : [];

  // Deduplicate by port preferring loopback addresses so Voicebox (:17493) is probed safely before wildcard (:17494)
  const portAddr = new Map();
  for (const l of listeners) {
    const p = Number(l.port);
    if (p < 1024 || p > 49151 || p === selfPort || SKIP_PROBE_PORTS.has(p)) continue;
    const isLoopback = l.address === '127.0.0.1' || l.address === '::1';
    if (!portAddr.has(p) || isLoopback) {
      portAddr.set(p, l.address);
    }
  }

  const candidatePorts = [...portAddr.keys()];
  const healthByPort = new Map();
  await runWithConcurrency(candidatePorts, 12, async (port) => {
    const h = await probeLocalHealth(port, 500);
    if (h) healthByPort.set(port, h);
  });

  return correlateWindowsSnapshot(raw, healthByPort);
}
