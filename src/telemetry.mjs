import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const RECENT_LIMIT = 120;
const HOURLY_LIMIT = 60;

/**
 * Parses `nvidia-smi --query-gpu=name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits`.
 */
export function parseNvidiaSmiRows(stdout) {
  if (!stdout || typeof stdout !== 'string') return { gpu: null, npu: null };
  const rows = stdout
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean);
  if (rows.length === 0) return { gpu: null, npu: null };

  const numOrNull = (val) => {
    const clean = String(val || '').trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(clean)) return null;
    const n = Number(clean);
    return Number.isFinite(n) ? n : null;
  };

  const parseRow = (line) => {
    const p = line.split(',');
    if (p.length < 7) return null;
    return {
      name: p[0].trim(),
      utilPct: numOrNull(p[1]),
      memUtilPct: numOrNull(p[2]),
      vramUsedMb: numOrNull(p[3]) !== null ? Math.round(numOrNull(p[3])) : null,
      vramTotalMb: numOrNull(p[4]) !== null ? Math.round(numOrNull(p[4])) : null,
      tempC: numOrNull(p[5]) !== null ? Math.round(numOrNull(p[5]) * 10) / 10 : null,
      powerW: numOrNull(p[6]) !== null ? Math.round(numOrNull(p[6]) * 10) / 10 : null,
    };
  };

  const parsed = rows.map(parseRow).filter(Boolean);
  if (parsed.length === 0) return { gpu: null, npu: null };

  const gpuIdx = parsed.findIndex((r) => !/\bnpu\b/i.test(r.name));
  const gpu = gpuIdx >= 0 ? parsed[gpuIdx] : null;
  const npuRow = parsed.find((r, i) => i !== gpuIdx && /\bnpu\b/i.test(r.name)) || null;
  const npu = npuRow
    ? {
        name: npuRow.name,
        utilPct: npuRow.utilPct ?? 0,
        tempC: npuRow.tempC,
        powerW: npuRow.powerW ?? 0,
      }
    : null;

  return { gpu, npu };
}

function snapshotCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export class TelemetryCollector extends EventEmitter {
  constructor({
    demo = false,
    intervalMs = 3000,
    gpuProbeFn = null,
    shouldPollGpuFn = () => true,
    recentLimit = RECENT_LIMIT,
    hourlyLimit = HOURLY_LIMIT,
  } = {}) {
    super();
    this.demo = Boolean(demo);
    this.intervalMs = intervalMs;
    this.recentLimit = recentLimit;
    this.hourlyLimit = hourlyLimit;
    this.gpuProbeFn = gpuProbeFn;
    this.shouldPollGpuFn = shouldPollGpuFn;
    this._nvidiaDisabled = false;

    this._timer = null;
    this._sampling = false;
    this._prevCpu = snapshotCpuTimes();
    this._recent = [];
    this._hourly = [];
    this._minuteBucket = [];
    this._lastMinuteKey = Math.floor(Date.now() / 60000);
    this._lastGpuCache = { gpu: null, npu: null };
    this._lastGpuAt = 0;

    this._contextMeta = {
      ramUsedGb: this.demo ? 31.4 : 0,
      ramTotalGb: this.demo ? 44.5 : 0,
      vramUsedMb: this.demo ? 22650 : 0,
      commitUsedGb: 0,
      commitTotalGb: 0,
      diskUsedGb: 0,
      diskTotalGb: 0,
      diskPct: 0,
      powerSource: 'AC',
      batteryPct: null,
      activeCount: 0,
      issueCount: 0,
      gpuName: this.demo ? 'Blackwell RTX Integrated GPU' : '',
      vramTotalMb: this.demo ? 65536 : 0,
      npu: this.demo ? { name: 'NVIDIA NPU', utilPct: 0, tempC: 44.0, powerW: 0 } : null,
    };

    if (this.demo) {
      this._seedDemoHistory();
    }
  }

  _seedDemoHistory() {
    const now = Date.now();
    for (let i = 29; i >= 0; i--) {
      const ts = now - i * this.intervalMs;
      const wave = Math.sin(i * 0.45);
      const ramPct = Math.round((68 + wave * 3.2) * 10) / 10;
      const sample = {
        ts,
        cpuPct: Math.max(2, Math.min(95, Math.round(16 + wave * 7 + (i % 5)))),
        ramUsedGb: Math.round((ramPct / 100) * 44.5 * 100) / 100,
        ramTotalGb: 44.5,
        ramPct,
        commitUsedGb: 54.2,
        commitTotalGb: 76.5,
        gpuUtilPct: Math.max(1, Math.round(9 + wave * 6)),
        gpuMemUtilPct: 4,
        vramUsedMb: Math.round(22650 + wave * 420),
        vramTotalMb: 65536,
        gpuTempC: Math.round((44.5 + wave * 1.4) * 10) / 10,
        gpuPowerW: Math.round((2.6 + Math.abs(wave) * 1.8) * 10) / 10,
        npu: { name: 'NVIDIA NPU', utilPct: 0, tempC: 43.8, powerW: 0 },
        diskPct: 64.3,
        powerSource: 'AC',
        batteryPct: 100,
        activeCount: 12,
        issueCount: 2,
      };
      this._recent.push(sample);
    }
    this._hourly.push(this._aggregateBucket(this._recent));
  }

  updateFromFullState(state) {
    if (!state?.system) return;
    const s = state.system;
    const diskPct = s.diskTotalGb > 0 ? Math.round((s.diskUsedGb / s.diskTotalGb) * 1000) / 10 : 0;
    const items = Array.isArray(state.items) ? state.items : [];
    this._contextMeta = {
      ...this._contextMeta,
      ramUsedGb: Number(s.ramUsedGb || this._contextMeta.ramUsedGb || 0),
      ramTotalGb: Number(s.ramTotalGb || this._contextMeta.ramTotalGb || 0),
      vramUsedMb: Number(s.vramUsedMb ?? this._contextMeta.vramUsedMb ?? 0),
      commitUsedGb: Number(s.commitUsedGb || 0),
      commitTotalGb: Number(s.commitTotalGb || 0),
      diskUsedGb: Number(s.diskUsedGb || 0),
      diskTotalGb: Number(s.diskTotalGb || 0),
      diskPct,
      powerSource: s.powerSource || 'AC',
      batteryPct: s.batteryPct ?? null,
      activeCount: items.filter((i) => i.status === 'running' || i.status === 'standby').length,
      issueCount: items.filter((i) => i.health === 'error' || i.health === 'warning').length,
      gpuName: s.gpuName || this._contextMeta.gpuName,
      vramTotalMb: Number(s.vramTotalMb || this._contextMeta.vramTotalMb || 0),
      npu: s.npu ?? this._contextMeta.npu,
    };
  }

  _computeCpuPct() {
    const cur = snapshotCpuTimes();
    const dIdle = cur.idle - this._prevCpu.idle;
    const dTotal = cur.total - this._prevCpu.total;
    this._prevCpu = cur;
    if (dTotal <= 0) return 0;
    const pct = ((dTotal - dIdle) / dTotal) * 100;
    return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
  }

  async _probeGpu() {
    if (this.gpuProbeFn) {
      return this.gpuProbeFn();
    }
    if (this.demo || process.platform !== 'win32' || this._nvidiaDisabled) {
      return this._lastGpuCache;
    }
    const now = Date.now();
    // Save battery when no browser SSE client is watching (poll GPU every 30s instead of 3s)
    const minInterval = this.shouldPollGpuFn() ? 0 : 30000;
    if (minInterval > 0 && now - this._lastGpuAt < minInterval) {
      return this._lastGpuCache;
    }
    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        [
          '--query-gpu=name,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw',
          '--format=csv,noheader,nounits',
        ],
        { timeout: 3000, maxBuffer: 64 * 1024, windowsHide: true },
      );
      this._lastGpuCache = parseNvidiaSmiRows(stdout);
      this._lastGpuAt = now;
      return this._lastGpuCache;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this._nvidiaDisabled = true;
      }
      return this._lastGpuCache;
    }
  }

  _aggregateBucket(bucket) {
    if (!bucket || bucket.length === 0) return null;
    const avg = (fn) => {
      const vals = bucket.map(fn).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length === 0) return null;
      return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
    };
    const last = bucket[bucket.length - 1];
    return {
      ts: last.ts,
      cpuPct: avg((x) => x.cpuPct) ?? 0,
      ramUsedGb: avg((x) => x.ramUsedGb) ?? last.ramUsedGb,
      ramTotalGb: last.ramTotalGb,
      ramPct: avg((x) => x.ramPct) ?? last.ramPct,
      gpuUtilPct: avg((x) => x.gpuUtilPct),
      vramUsedMb: avg((x) => x.vramUsedMb) !== null ? Math.round(avg((x) => x.vramUsedMb)) : null,
      vramTotalMb: last.vramTotalMb,
      gpuTempC: avg((x) => x.gpuTempC),
      gpuPowerW: avg((x) => x.gpuPowerW),
      diskPct: last.diskPct,
    };
  }

  _pushSample(sample) {
    this._recent.push(sample);
    if (this._recent.length > this.recentLimit) {
      this._recent.splice(0, this._recent.length - this.recentLimit);
    }

    const minKey = Math.floor(sample.ts / 60000);
    if (minKey !== this._lastMinuteKey && this._minuteBucket.length > 0) {
      const rolled = this._aggregateBucket(this._minuteBucket);
      if (rolled) {
        this._hourly.push(rolled);
        if (this._hourly.length > this.hourlyLimit) {
          this._hourly.splice(0, this._hourly.length - this.hourlyLimit);
        }
      }
      this._minuteBucket = [];
      this._lastMinuteKey = minKey;
    }
    this._minuteBucket.push(sample);
    this.emit('sample', sample);
  }

  async sample() {
    if (this._sampling) return this.getLatest();
    this._sampling = true;
    try {
      const now = Date.now();
      if (this.demo) {
        // Rebase gently around _contextMeta so unload/shutdown actions stay reflected in demo sparklines
        const baseRamTotal = this._contextMeta.ramTotalGb || 44.5;
        const baseRamUsed = this._contextMeta.ramUsedGb || 31.4;
        const ramUsedGb = Math.max(2, Math.min(baseRamTotal, Math.round((baseRamUsed + (Math.random() - 0.5) * 0.4) * 100) / 100));
        const ramPct = Math.round((ramUsedGb / baseRamTotal) * 1000) / 10;
        const baseVram = this._contextMeta.vramUsedMb ?? 22650;
        const vramUsedMb = Math.max(400, Math.round(baseVram + (Math.random() - 0.5) * 160));
        const last = this._recent[this._recent.length - 1] || {};
        const cpuPct = Math.max(2, Math.min(92, Math.round(((last.cpuPct ?? 16) + (Math.random() - 0.5) * 4) * 10) / 10));
        const sample = {
          ts: now,
          cpuPct,
          ramUsedGb,
          ramTotalGb: baseRamTotal,
          ramPct,
          commitUsedGb: this._contextMeta.commitUsedGb || 54.2,
          commitTotalGb: this._contextMeta.commitTotalGb || 76.5,
          gpuUtilPct: Math.max(0, Math.min(100, Math.round((last.gpuUtilPct ?? 8) + (Math.random() - 0.5) * 5))),
          gpuMemUtilPct: 4,
          vramUsedMb,
          vramTotalMb: this._contextMeta.vramTotalMb || 65536,
          gpuTempC: Math.round(Math.max(38, Math.min(82, (last.gpuTempC ?? 45) + (Math.random() - 0.5) * 0.8)) * 10) / 10,
          gpuPowerW: Math.round(Math.max(1.5, Math.min(60, (last.gpuPowerW ?? 2.8) + (Math.random() - 0.5) * 0.6)) * 10) / 10,
          npu: this._contextMeta.npu,
          diskPct: this._contextMeta.diskPct || 64.3,
          powerSource: this._contextMeta.powerSource,
          batteryPct: this._contextMeta.batteryPct,
          activeCount: this._contextMeta.activeCount,
          issueCount: this._contextMeta.issueCount,
        };
        this._pushSample(sample);
        return sample;
      }

      const cpuPct = this._computeCpuPct();
      const ramTotalGb = Math.round((os.totalmem() / 1024 ** 3) * 100) / 100;
      const ramFreeGb = Math.round((os.freemem() / 1024 ** 3) * 100) / 100;
      const ramUsedGb = Math.max(0, Math.round((ramTotalGb - ramFreeGb) * 100) / 100);
      const ramPct = ramTotalGb > 0 ? Math.round((ramUsedGb / ramTotalGb) * 1000) / 10 : 0;

      const { gpu, npu } = await this._probeGpu();
      if (gpu?.name) this._contextMeta.gpuName = gpu.name;
      if (gpu?.vramTotalMb) this._contextMeta.vramTotalMb = gpu.vramTotalMb;
      if (npu) this._contextMeta.npu = npu;

      const sample = {
        ts: now,
        cpuPct,
        ramUsedGb,
        ramTotalGb,
        ramPct,
        commitUsedGb: this._contextMeta.commitUsedGb,
        commitTotalGb: this._contextMeta.commitTotalGb,
        gpuUtilPct: gpu?.utilPct ?? null,
        gpuMemUtilPct: gpu?.memUtilPct ?? null,
        vramUsedMb: gpu?.vramUsedMb ?? null,
        vramTotalMb: gpu?.vramTotalMb ?? this._contextMeta.vramTotalMb ?? 0,
        gpuTempC: gpu?.tempC ?? null,
        gpuPowerW: gpu?.powerW ?? null,
        npu: npu ?? this._contextMeta.npu,
        diskPct: this._contextMeta.diskPct,
        powerSource: this._contextMeta.powerSource,
        batteryPct: this._contextMeta.batteryPct,
        activeCount: this._contextMeta.activeCount,
        issueCount: this._contextMeta.issueCount,
      };
      this._pushSample(sample);
      return sample;
    } finally {
      this._sampling = false;
    }
  }

  start() {
    if (this._timer) return;
    this.sample().catch(() => {});
    this._timer = setInterval(() => {
      this.sample().catch(() => {});
    }, this.intervalMs);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  getLatest() {
    return this._recent[this._recent.length - 1] || null;
  }

  getSnapshot() {
    return {
      current: this.getLatest(),
      recent: [...this._recent],
      hourly: [...this._hourly],
      intervalMs: this.intervalMs,
    };
  }
}
