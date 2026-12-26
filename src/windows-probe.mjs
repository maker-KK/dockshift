import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { promisify } from 'node:util';
import {
  classifyItem,
  estimateMobilityImpact,
  isProtectedItem,
  recommendModeDefaults,
} from './classifier.mjs';

const execFileAsync = promisify(execFile);

/**
 * Encodes a PowerShell script to UTF-16LE Base64 for safe -EncodedCommand execution
 * (immune to shell quoting & escaping pitfalls).
 */
export function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export async function runPowerShell(script, { timeoutMs = 20000 } = {}) {
  const encoded = encodePowerShell(
    `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n${script}`,
  );
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout: timeoutMs, maxBuffer: 12 * 1024 * 1024, windowsHide: true },
  );
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

function probeLocalHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/health', timeout: timeoutMs },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          if (data.length < 4096) data += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

const PROBE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'

$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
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

$gpuName = ''
$vramUsedMb = 0
$vramTotalMb = 0
$gpuTempC = $null
$gpuPowerW = $null
$nv = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($nv) {
  $nvOut = & nvidia-smi --query-gpu=name,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits 2>$null | Select-Object -First 1
  if ($nvOut) {
    $parts = $nvOut -split ','
    if ($parts.Count -ge 5) {
      $gpuName = $parts[0].Trim()
      if ($parts[1].Trim() -match '^[0-9.]+$') { $vramUsedMb = [int][math]::Round([double]$parts[1].Trim()) }
      if ($parts[2].Trim() -match '^[0-9.]+$') { $vramTotalMb = [int][math]::Round([double]$parts[2].Trim()) }
      if ($parts[3].Trim() -match '^[0-9.]+$') { $gpuTempC = [math]::Round([double]$parts[3].Trim(), 1) }
      if ($parts[4].Trim() -match '^[0-9.]+$') { $gpuPowerW = [math]::Round([double]$parts[4].Trim(), 1) }
    }
  }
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
  } catch {
    # Skip unreadable individual task without aborting scan
  }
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

$startups = @()
$runKey = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue
if ($runKey) {
  $runKey.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
    $val = [string]$_.Value
    $exeMatch = [regex]::Match($val, '([^\\\\/"]+)\\.exe', 'IgnoreCase')
    $exeStem = if ($exeMatch.Success) { $exeMatch.Groups[1].Value.ToLowerInvariant() } else { '' }
    $runningProcs = if ($exeStem -and $procsByName.ContainsKey($exeStem)) { $procsByName[$exeStem] } else { @() }
    $ramMb = [math]::Round((($runningProcs | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
    $commitMb = [math]::Round((($runningProcs | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB, 1)
    $startups += [PSCustomObject]@{
      name = $_.Name
      kind = 'registry-run'
      enabled = Get-AppState $saRun $_.Name
      command = $val
      processName = $exeStem
      runningCount = $runningProcs.Count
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
      $runningCount = 0
      $ramMb = 0
      $commitMb = 0
      # Match script filename inside running process command lines
      $scriptMatch = [regex]::Match($cmd, '([^\\\\/"]+\\.(ps1|py|pyw|mjs|js|exe))', 'IgnoreCase')
      if ($scriptMatch.Success) {
        $needle = $scriptMatch.Groups[1].Value
        $hits = $cimProcs.Values | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }
        foreach ($h in $hits) {
          $gp = $procById[[int]$h.ProcessId]
          if ($gp) {
            $runningCount++
            $ramMb += ($gp.WorkingSet64 / 1MB)
            $commitMb += ($gp.PrivateMemorySize64 / 1MB)
          }
        }
      }
      $startups += [PSCustomObject]@{
        name = $_.Name
        kind = 'startup-folder'
        enabled = Get-AppState $saFld $_.Name
        command = $cmd
        processName = ''
        runningCount = $runningCount
        ramMb = [math]::Round($ramMb, 1)
        commitMb = [math]::Round($commitMb, 1)
      }
    }
  }
}

# 3. Third-Party Running Windows Services (+ key stopped ones)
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
  $k = "$($_.OwningProcess):$($_.LocalPort)"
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
    cpuName = if ($cpu) { $cpu.Name.Trim() } else { 'CPU' }
    cpuLoadPct = if ($cpu -and $null -ne $cpu.LoadPercentage) { [int]$cpu.LoadPercentage } else { 0 }
    ramUsedGb = $ramUsedGb
    ramTotalGb = $ramTotalGb
    commitUsedGb = $commitUsedGb
    commitTotalGb = $commitTotalGb
    gpuName = $gpuName
    vramUsedMb = $vramUsedMb
    vramTotalMb = $vramTotalMb
    gpuTempC = $gpuTempC
    gpuPowerW = $gpuPowerW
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
  wsl = $wslInfo
}
$payload | ConvertTo-Json -Depth 5 -Compress
`;

function extractScriptContext(command) {
  if (!command) return { text: '', scriptFiles: new Set(), explicitPorts: new Set() };
  let text = String(command);
  const scriptFiles = new Set();
  const explicitPorts = new Set();

  // Read referenced .ps1/.cmd/.bat launcher scripts (bounded to 16 KB) for exact port & config filenames
  const psMatches = [...text.matchAll(/([A-Za-z]:[^"\r\n]+\.(?:ps1|cmd|bat))/gi)];
  for (const m of psMatches) {
    const filePath = m[1].trim();
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).size <= 64 * 1024) {
        text += '\n' + fs.readFileSync(filePath, 'utf8').slice(0, 16384);
      }
    } catch {
      // ignore unreadable scripts
    }
  }

  // Extract explicit unique script/config filenames (excluding generic runtimes & common entrypoints)
  const genericBins = /^(python|pythonw|node|cmd|powershell|pwsh|wscript|cscript|basalt|llama-server|uvicorn|run-ps-hidden|server|index|main|app|cli|start|run)\.(exe|vbs|py|pyw|js|mjs)$/i;
  for (const m of text.matchAll(/([A-Za-z0-9._-]{4,}\.(?:py|pyw|mjs|js|json|toml|yaml|yml|exe))/gi)) {
    const fname = m[1].toLowerCase();
    if (!genericBins.test(fname)) {
      scriptFiles.add(fname);
    }
  }

  // Extract explicit server-bind port flags (never match client URLs like http://127.0.0.1:PORT)
  for (const m of text.matchAll(/(?:--port|--listen-port|-port\b|\bport\s*[=:])[\s"'=]*(\d{4,5})\b/gi)) {
    const p = Number(m[1]);
    if (p >= 1024 && p < 49152) explicitPorts.add(p);
  }

  return { text: text.toLowerCase(), scriptFiles, explicitPorts };
}

function matchPortHints(command, listeners, { isDisabled = false, claimedPorts = null } = {}) {
  const matched = [];
  if (!command || isDisabled) return matched;
  const ctx = extractScriptContext(command);

  for (const l of listeners) {
    if (claimedPorts && claimedPorts.has(l.port)) continue;
    const lCmd = (l.command || '').toLowerCase();

    // 1. Exact explicit server-bind port declared by the task or its launcher script
    if (ctx.explicitPorts.has(l.port)) {
      matched.push(l);
      continue;
    }

    // 2. Exact unique script/config filename appears in the live listener command line
    let fileHit = false;
    for (const fname of ctx.scriptFiles) {
      if (lCmd.includes(fname)) {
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

export async function probeWindowsHost() {
  const { stdout } = await runPowerShell(PROBE_SCRIPT, { timeoutMs: 25000 });
  if (!stdout) {
    throw new Error('Windows probe returned empty output');
  }
  const raw = JSON.parse(stdout);
  const listeners = Array.isArray(raw.listeners) ? raw.listeners : [];
  const basaltStats = Array.isArray(raw.basaltStats) ? raw.basaltStats : [];
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const startups = Array.isArray(raw.startups) ? raw.startups : [];
  const services = Array.isArray(raw.services) ? raw.services : [];

  // Probe local HTTP health endpoints on high-port listeners (18000-19999) in parallel
  const healthByPort = new Map();
  const candidatePorts = [...new Set(listeners.map((l) => l.port).filter((p) => p >= 8000 && p <= 19999))];
  await Promise.all(
    candidatePorts.map(async (port) => {
      const h = await probeLocalHealth(port, 600);
      if (h) healthByPort.set(port, h);
    }),
  );

  // Correlate loaded Basalt engine process (heavy private commit) to loaded Basalt health port
  const heavyBasalt = basaltStats.reduce(
    (max, b) => (b.commitMb > (max?.commitMb || 0) ? b : max),
    null,
  );

  const items = [];
  const claimedPorts = new Set();

  // 1. Scheduled Tasks
  for (const t of tasks) {
    const isDisabled = t.state === 'Disabled';
    const correlated = matchPortHints(t.command, listeners, { isDisabled, claimedPorts });
    // Generic correlation for enabled Basalt/LLM tasks -> port where health.service === 'basalt'
    if (!isDisabled && /basalt|llm|vlm|inference|model/i.test(`${t.name} ${t.command || ''}`)) {
      const taskText = `${t.name} ${t.command || ''}`.toLowerCase();
      for (const [port, h] of healthByPort.entries()) {
        if (claimedPorts.has(port) || h.service !== 'basalt') continue;
        const modelTokens = String(h.model || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((tok) => tok.length >= 4 && !/^(nvfp4|fp16|bf16|gguf|model|chat|instruct|base)$/.test(tok));
        if (modelTokens.some((tok) => taskText.includes(tok))) {
          const hit = listeners.find((l) => l.port === port);
          if (hit && !correlated.includes(hit)) correlated.push(hit);
        }
      }
    }

    let ramMb = 0;
    let commitMb = 0;
    let vramMb = 0;
    let supportsUnload = false;
    let modelLoaded = false;
    let modelName = null;
    const ports = [];
    const pids = [];

    for (const c of correlated) {
      claimedPorts.add(c.port);
      ports.push(c.port);
      pids.push(c.pid);
      ramMb += Number(c.ramMb || 0);
      commitMb += Number(c.commitMb || 0);
      const h = healthByPort.get(c.port);
      if (h && h.service === 'basalt') {
        supportsUnload = true;
        modelName = h.model || null;
        if (h.loaded === true) {
          modelLoaded = true;
          if (heavyBasalt) {
            ramMb += Number(heavyBasalt.ramMb || 0);
            commitMb += Number(heavyBasalt.commitMb || 0);
          }
          // Attribute majority of non-desktop GPU VRAM when loaded
          if (raw.system.vramUsedMb > 4500) {
            vramMb = Math.max(0, raw.system.vramUsedMb - 3100);
          }
        }
      }
    }

    const disabled = t.state === 'Disabled';
    const isRunning = t.state === 'Running' || correlated.length > 0;
    const isError = t.lastResult === 78 || (t.lastResult !== 0 && t.lastResult !== 267009 && t.lastResult !== 267011 && t.lastResult !== 2147946720 && t.lastResult !== 1073807364);
    let status = 'stopped';
    if (disabled) status = 'disabled';
    else if (supportsUnload && !modelLoaded && isRunning) status = 'standby';
    else if (isRunning) status = 'running';
    else if (t.state === 'Ready') status = 'scheduled';

    const base = {
      id: `task:${t.taskPath}${t.name}`,
      rawName: t.name,
      taskPath: t.taskPath,
      name: t.name,
      displayName: modelName ? `${t.name} (${modelName})` : t.name,
      sourceType: 'task',
      status,
      health: isError ? 'error' : 'ok',
      lastExitCode: t.lastResult,
      lastRun: t.lastRun,
      isActive: !disabled && (isRunning || t.state === 'Ready'),
      enabledAtBoot: !disabled,
      supportsUnload,
      modelLoaded,
      unloadPort: supportsUnload ? ports[0] : null,
      requiresAdmin: t.runLevel === 'Highest',
      ramMb: Math.round(ramMb),
      commitMb: Math.round(commitMb),
      vramMb: Math.round(vramMb),
      ports,
      pids,
      trigger: t.trigger || 'Scheduled Task',
      command: t.command,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 2. WSL2 Virtual Machine
  if (raw.wsl && Array.isArray(raw.wsl.distros) && raw.wsl.distros.length > 0) {
    const wslListeners = listeners.filter((l) => /wslrelay/i.test(l.processName));
    for (const wl of wslListeners) claimedPorts.add(wl.port);
    const base = {
      id: 'wsl:vm',
      rawName: 'vmmemWSL',
      name: 'WSL2 Subsystem',
      displayName: `WSL2 (${raw.wsl.distros.map((d) => d.replace(/^\*\s*/, '').split(/\s+/)[0]).join(', ')})`,
      sourceType: 'wsl',
      status: raw.wsl.running ? 'running' : 'stopped',
      health: 'ok',
      isActive: Boolean(raw.wsl.running),
      enabledAtBoot: false,
      supportsUnload: false,
      requiresAdmin: false,
      ramMb: Math.round(raw.wsl.ramMb || 0),
      commitMb: Math.round(raw.wsl.commitMb || 0),
      vramMb: 0,
      ports: wslListeners.map((l) => l.port),
      pids: [],
      trigger: 'On-Demand Linux VM',
      command: raw.wsl.distros.join(' | '),
    };
    base.category = 'virtualization';
    base.protected = false;
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 3. Startup Apps
  for (const s of startups) {
    const correlated = matchPortHints(s.command, listeners, { isDisabled: !s.enabled, claimedPorts });
    for (const c of correlated) claimedPorts.add(c.port);
    const isRunning = s.runningCount > 0 || correlated.length > 0;
    const base = {
      id: `startup:${s.kind}:${s.name}`,
      rawName: s.name,
      startupKind: s.kind,
      name: s.name,
      displayName: s.name.replace(/\.lnk$/i, ''),
      sourceType: 'startup',
      status: isRunning ? 'running' : s.enabled ? 'stopped' : 'disabled',
      health: 'ok',
      isActive: isRunning || Boolean(s.enabled),
      enabledAtBoot: Boolean(s.enabled),
      supportsUnload: false,
      requiresAdmin: false,
      ramMb: Math.round(s.ramMb || 0),
      commitMb: Math.round(s.commitMb || 0),
      vramMb: 0,
      ports: correlated.map((c) => c.port),
      pids: correlated.map((c) => c.pid),
      processName: s.processName,
      trigger: s.kind === 'startup-folder' ? 'Startup Folder' : 'Registry Run',
      command: s.command,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 4. Third-party Windows Services
  for (const sv of services) {
    const correlated = listeners.filter((l) => l.pid === sv.pid);
    for (const c of correlated) claimedPorts.add(c.port);
    const isRunning = sv.state === 'Running';
    const base = {
      id: `service:${sv.name}`,
      rawName: sv.name,
      name: sv.name,
      displayName: sv.displayName || sv.name,
      sourceType: 'service',
      status: isRunning ? 'running' : 'stopped',
      health: /nossvc|wizvera/i.test(sv.name) && isRunning ? 'warning' : 'ok',
      isActive: isRunning,
      enabledAtBoot: sv.startMode === 'Auto',
      supportsUnload: false,
      requiresAdmin: true,
      ramMb: Math.round(sv.ramMb || 0),
      commitMb: Math.round(sv.commitMb || 0),
      vramMb: 0,
      ports: correlated.map((c) => c.port),
      pids: sv.pid > 0 ? [sv.pid] : [],
      trigger: `Windows Service (${sv.startMode})`,
      command: sv.command,
    };
    base.category = classifyItem(base);
    base.protected = isProtectedItem(base);
    base.impact = estimateMobilityImpact(base);
    base.recommendedModes = recommendModeDefaults(base);
    items.push(base);
  }

  // 5. Remaining unclaimed active local port listeners (ad-hoc dev servers / background daemons)
  const listenerByPid = new Map();
  for (const l of listeners) {
    if (claimedPorts.has(l.port)) continue;
    if (!listenerByPid.has(l.pid)) {
      listenerByPid.set(l.pid, { ...l, ports: [l.port] });
    } else {
      listenerByPid.get(l.pid).ports.push(l.port);
    }
  }
  for (const l of listenerByPid.values()) {
    const labelMatch = (l.command || '').match(/([^\\/"]+\.(?:py|mjs|js|exe))/i);
    const friendly = labelMatch && !/^(python|node|cmd|powershell)\.exe$/i.test(labelMatch[1])
      ? `${l.processName.replace(/\.exe$/i, '')} · ${labelMatch[1]}`
      : `${l.processName.replace(/\.exe$/i, '')} (:${l.ports[0]})`;

    const base = {
      id: `listener:${l.pid}:${l.ports[0]}`,
      rawName: l.processName,
      name: friendly,
      displayName: friendly,
      sourceType: 'listener',
      status: 'running',
      health: /nosstarter|delfino/i.test(l.processName) ? 'warning' : 'ok',
      isActive: true,
      enabledAtBoot: false,
      supportsUnload: false,
      requiresAdmin: !l.command,
      ramMb: Math.round(l.ramMb || 0),
      commitMb: Math.round(l.commitMb || 0),
      vramMb: 0,
      ports: l.ports,
      pids: [l.pid],
      trigger: `Port Listener (${l.ports.map((p) => `:${p}`).join(', ')})`,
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
    system: raw.system,
    items,
  };
}
