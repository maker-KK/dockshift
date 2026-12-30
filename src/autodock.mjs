import { runPowerShell } from './windows-probe.mjs';

/**
 * Lightweight Auto-Dock Watcher:
 * Monitors AC power + HDMI external/dummy display + Win32 user idle time (GetLastInputInfo).
 * When AC power and the configured HDMI display stay connected continuously AND
 * there has been no input or state change for `delaySeconds` (default 300s = 5 min),
 * it automatically triggers the target DockShift mode (default: 'home-server').
 *
 * Contains zero user-specific identifiers or hardcoded EDIDs.
 */

const SENSOR_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
if (-not ('DockShiftNative.IdleHelper' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace DockShiftNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  public static class IdleHelper {
    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    public static double GetIdleSeconds() {
      LASTINPUTINFO info = new LASTINPUTINFO();
      info.cbSize = (uint)Marshal.SizeOf(info);
      if (!GetLastInputInfo(ref info)) return 0;
      uint tick = unchecked((uint)Environment.TickCount);
      uint diff = unchecked(tick - info.dwTime);
      return Math.Round(diff / 1000.0, 1);
    }
  }
}
'@
}

$ps = [System.Windows.Forms.SystemInformation]::PowerStatus
$onAc = ($ps.PowerLineStatus -eq [System.Windows.Forms.PowerLineStatus]::Online)
$batPct = if ($ps.BatteryLifePercent -le 1.0 -and $ps.BatteryLifePercent -ge 0) { [int][math]::Round($ps.BatteryLifePercent * 100) } else { $null }
$idleSec = [DockShiftNative.IdleHelper]::GetIdleSeconds()

$idMap = @{}
Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID | ForEach-Object {
  $mfr = if ($_.ManufacturerName) { ([System.Text.Encoding]::ASCII.GetString($_.ManufacturerName) -replace "\`0",'').Trim() } else { '' }
  $name = if ($_.UserFriendlyName) { ([System.Text.Encoding]::ASCII.GetString($_.UserFriendlyName) -replace "\`0",'').Trim() } else { '' }
  $prod = if ($_.ProductCodeID) { ([System.Text.Encoding]::ASCII.GetString($_.ProductCodeID) -replace "\`0",'').Trim() } else { '' }
  $idMap[$_.InstanceName] = [PSCustomObject]@{ mfr = $mfr; name = $name; product = $prod }
}

$displays = @()
Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorConnectionParams | Where-Object { $_.Active } | ForEach-Object {
  $inst = [string]$_.InstanceName
  $tech = [int]$_.VideoOutputTechnology
  # D3DKMDT_VOT_HDMI = 5, D3DKMDT_VOT_DISPLAYPORT_EXTERNAL = 10, D3DKMDT_VOT_INTERNAL/LVDS/eDP = 11 or 2147483648
  $isHdmi = ($tech -eq 5)
  $isInternal = ($tech -eq 11 -or $tech -lt 0 -or $tech -eq 0)
  $meta = $idMap[$inst]
  $displays += [PSCustomObject]@{
    instance = $inst
    tech = $tech
    isHdmi = $isHdmi
    isInternal = $isInternal
    mfr = if ($meta) { $meta.mfr } else { '' }
    name = if ($meta) { $meta.name } else { '' }
    product = if ($meta) { $meta.product } else { '' }
  }
}

[PSCustomObject]@{
  onAc = $onAc
  batteryPct = $batPct
  idleSec = $idleSec
  displays = @($displays)
} | ConvertTo-Json -Depth 4 -Compress
`;

export async function probeDockSensorsWindows() {
  const { stdout } = await runPowerShell(SENSOR_SCRIPT, { timeoutMs: 8000 });
  if (!stdout) throw new Error('Empty sensor probe output');
  const parsed = JSON.parse(stdout);
  const displays = Array.isArray(parsed.displays)
    ? parsed.displays
    : parsed.displays
      ? [parsed.displays]
      : [];
  return {
    onAc: Boolean(parsed.onAc),
    batteryPct: parsed.batteryPct ?? null,
    idleSec: Math.max(0, Number(parsed.idleSec || 0)),
    displays,
    sampledAt: new Date().toISOString(),
  };
}

export function createDemoSensors() {
  return {
    onAc: true,
    batteryPct: 100,
    idleSec: 42,
    displays: [
      { instance: 'DISPLAY\\INTERNAL\\0', tech: 11, isHdmi: false, isInternal: true, mfr: 'LGD', name: 'Built-in Panel', product: '0001' },
      { instance: 'DISPLAY\\DUM4K01\\UID4352_0', tech: 5, isHdmi: true, isInternal: false, mfr: 'HDM', name: '4K HDMI Dummy', product: '4K01' },
    ],
    sampledAt: new Date().toISOString(),
  };
}

export function matchHdmiDisplay(displays, filterText = '') {
  const hdmiDisplays = (displays || []).filter((d) => d.isHdmi);
  if (hdmiDisplays.length === 0) return null;
  const needle = String(filterText || '').trim().toLowerCase();
  if (!needle) return hdmiDisplays[0];
  return (
    hdmiDisplays.find((d) => {
      const hay = `${d.instance || ''} ${d.mfr || ''} ${d.name || ''} ${d.product || ''}`.toLowerCase();
      return hay.includes(needle);
    }) || null
  );
}

/**
 * Pure deterministic evaluator + stateful session tracker for Auto-Dock.
 */
export class AutoDockWatcher {
  constructor({
    profileStore,
    onTriggerMode,
    sensorFn = probeDockSensorsWindows,
    intervalMs = 10000,
    nowFn = () => Date.now(),
    demo = false,
  }) {
    this.profileStore = profileStore;
    this.onTriggerMode = onTriggerMode;
    this.sensorFn = demo ? async () => createDemoSensors() : sensorFn;
    this.intervalMs = intervalMs;
    this.nowFn = nowFn;
    this.demo = demo;

    this._timer = null;
    this._ticking = false;
    this._lastSensors = null;
    this._conditionMetSince = null;
    this._lastStabilityAnchor = null;
    this._lastDisplaySig = '';
    this._triggeredForSession = false;
    this._lastTriggeredAt = null;
    this._lastError = null;
    this._triggerInFlight = false;
  }

  start() {
    if (this._timer) return;
    // Initial sample right away (non-blocking)
    this.tick().catch(() => {});
    this._timer = setInterval(() => {
      this.tick().catch(() => {});
    }, this.intervalMs);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  /**
   * Call when the user manually switches mode so the 5-minute stability timer resets cleanly.
   */
  notifyManualModeChange() {
    const now = this.nowFn();
    this._lastStabilityAnchor = now;
    this._triggeredForSession = false;
  }

  async tick() {
    if (this._ticking) return this.getStatus();
    this._ticking = true;
    try {
      const sensors = await this.sensorFn();
      this._lastSensors = sensors;
      this._lastError = null;
      await this._evaluate(sensors);
    } catch (err) {
      this._lastError = err.message || 'Sensor probe failed';
    } finally {
      this._ticking = false;
    }
    return this.getStatus();
  }

  async _evaluate(sensors) {
    const cfg = this.profileStore.getAutoDockConfig();
    const now = this.nowFn();
    const matchedHdmi = matchHdmiDisplay(sensors.displays, cfg.displayFilter);
    const displaySig = (sensors.displays || [])
      .map((d) => `${d.instance}:${d.tech}`)
      .sort()
      .join('|');

    const acOk = !cfg.requireAc || Boolean(sensors.onAc);
    const hdmiOk = !cfg.requireHdmi || Boolean(matchedHdmi);
    const conditionsMet = acOk && hdmiOk;

    // Reset if conditions are no longer met (e.g., unplugged power or HDMI dummy)
    if (!conditionsMet) {
      this._conditionMetSince = null;
      this._lastStabilityAnchor = null;
      this._triggeredForSession = false;
      this._lastDisplaySig = displaySig;
      return;
    }

    // First moment conditions became true, or display topology changed
    if (this._conditionMetSince === null || displaySig !== this._lastDisplaySig) {
      this._conditionMetSince = now;
      this._lastStabilityAnchor = now;
      this._triggeredForSession = false;
      this._lastDisplaySig = displaySig;
    }

    if (!cfg.enabled) return;

    const currentActiveMode = this.profileStore.getAll().activeMode;
    if (currentActiveMode === cfg.targetMode) {
      // Already in target mode; keep marked satisfied for this dock session
      return;
    }

    if (this._triggeredForSession || this._triggerInFlight) return;

    const delaySec = Math.max(10, Number(cfg.delaySeconds || 300));
    const anchor = Math.max(this._conditionMetSince, this._lastStabilityAnchor || 0);
    const stableSec = (now - anchor) / 1000;
    const idleSec = cfg.requireIdle ? Number(sensors.idleSec || 0) : stableSec;
    const effectiveElapsedSec = Math.min(stableSec, idleSec);

    if (effectiveElapsedSec >= delaySec) {
      this._triggerInFlight = true;
      this._triggeredForSession = true;
      try {
        await this.onTriggerMode(cfg.targetMode, {
          reason: `Auto-Dock triggered (AC=${sensors.onAc}, HDMI=${matchedHdmi?.name || matchedHdmi?.instance || 'any'}, idle=${Math.round(idleSec)}s, stable=${Math.round(stableSec)}s)`,
        });
        this._lastTriggeredAt = new Date(now).toISOString();
      } catch (err) {
        this._lastError = err.message || 'Auto-Dock mode switch failed';
        this._triggeredForSession = false;
      } finally {
        this._triggerInFlight = false;
      }
    }
  }

  getStatus() {
    const cfg = this.profileStore.getAutoDockConfig();
    const activeMode = this.profileStore.getAll().activeMode;
    const sensors = this._lastSensors;
    const now = this.nowFn();
    const matchedHdmi = sensors ? matchHdmiDisplay(sensors.displays, cfg.displayFilter) : null;
    const acOk = sensors ? !cfg.requireAc || Boolean(sensors.onAc) : false;
    const hdmiOk = sensors ? !cfg.requireHdmi || Boolean(matchedHdmi) : false;
    const conditionsMet = Boolean(sensors && acOk && hdmiOk);

    const delaySec = Math.max(10, Number(cfg.delaySeconds || 300));
    let stableSec = 0;
    let effectiveElapsedSec = 0;
    let remainingSec = delaySec;

    if (conditionsMet && this._conditionMetSince !== null) {
      const anchor = Math.max(this._conditionMetSince, this._lastStabilityAnchor || 0);
      stableSec = Math.max(0, Math.floor((now - anchor) / 1000));
      const idleSec = cfg.requireIdle ? Math.max(0, Math.floor(sensors.idleSec || 0)) : stableSec;
      effectiveElapsedSec = Math.min(stableSec, idleSec);
      remainingSec = Math.max(0, delaySec - effectiveElapsedSec);
    }

    let phase = 'disabled';
    if (!cfg.enabled) {
      phase = 'disabled';
    } else if (!sensors) {
      phase = 'initializing';
    } else if (!conditionsMet) {
      phase = 'waiting-hardware';
    } else if (activeMode === cfg.targetMode) {
      phase = 'active-in-target';
    } else if (this._triggerInFlight) {
      phase = 'triggering';
    } else {
      phase = 'countdown';
    }

    return {
      config: cfg,
      phase,
      conditionsMet,
      onAc: sensors ? Boolean(sensors.onAc) : null,
      batteryPct: sensors?.batteryPct ?? null,
      idleSec: sensors ? Math.floor(sensors.idleSec || 0) : 0,
      stableSec,
      effectiveElapsedSec,
      remainingSec,
      matchedHdmi,
      hdmiDisplays: (sensors?.displays || []).filter((d) => d.isHdmi),
      allDisplays: sensors?.displays || [],
      lastTriggeredAt: this._lastTriggeredAt,
      sampledAt: sensors?.sampledAt || null,
      error: this._lastError,
    };
  }
}
