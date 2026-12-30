import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseNvidiaSmiRows } from '../src/telemetry.mjs';
import {
  correlateWindowsSnapshot,
  extractScriptContext,
  matchPortHints,
  probeLocalHealth,
} from '../src/windows-probe.mjs';

describe('windows-probe recursive context, correlation & no-wake health', () => {
  it('follows .vbs -> .ps1 -> .py recursively, parses PS array ports, and skips upstream URLs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-probe-'));
    try {
      const vbsPath = path.join(dir, 'run-hidden.vbs');
      const ps1Path = path.join(dir, 'start-svc.ps1');
      const logPath = path.join(dir, 'svc.log');

      fs.writeFileSync(
        vbsPath,
        `Set sh = CreateObject("WScript.Shell")\nsh.Run "powershell.exe -File ""${ps1Path}""", 0, False`,
        'utf8',
      );
      fs.writeFileSync(
        ps1Path,
        `
$upstream = 'http://127.0.0.1:18447/v1'
$pingUrl = 'http://127.0.0.1:17496/gateway/ping'
Start-Process app.exe -ArgumentList @('--port', '18434', '--upstream-port', '18447', '--log-file', '${logPath}')
`,
        'utf8',
      );

      const ctx = extractScriptContext(`wscript.exe "${vbsPath}"`);
      assert.equal(ctx.explicitPorts.has(17496), true);
      assert.equal(ctx.explicitPorts.has(18434), true);
      assert.equal(ctx.explicitPorts.has(18447), false, 'upstream client ports must be excluded');
      assert.equal(ctx.logPaths.includes(logPath), true);

      const inlineCtx = extractScriptContext(
        'python.exe C:\\Apps\\qwen\\gateway.py --host 127.0.0.1 --port 18448 --upstream-host 127.0.0.1 --upstream-port 18447 --embedding-url "http://127.0.0.1:18449/v1/embeddings"',
      );
      assert.equal(inlineCtx.explicitPorts.has(18448), true);
      assert.equal(inlineCtx.explicitPorts.has(18447), false);
      assert.equal(inlineCtx.explicitPorts.has(18449), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prevents generic gateway.py from hijacking voicebox_gateway.py or cohere_asr_gateway.py', () => {
    const listeners = [
      { port: 18448, address: '127.0.0.1', pid: 100, processName: 'python.exe', command: 'python.exe C:\\Apps\\qwen-memory\\gateway.py --port 18448' },
      { port: 17493, address: '127.0.0.1', pid: 200, processName: 'python.exe', command: 'python.exe C:\\Apps\\Voicebox\\voicebox_gateway.py' },
      { port: 17496, address: '127.0.0.1', pid: 300, processName: 'python.exe', command: 'python.exe C:\\Apps\\Cohere-ASR\\cohere_asr_gateway.py' },
    ];

    const hits = matchPortHints(
      'python.exe C:\\Apps\\qwen-memory\\gateway.py --host 127.0.0.1 --port 18448 --upstream-port 18447',
      listeners,
    );
    assert.deepEqual(hits.map((h) => h.port), [18448]);
  });

  it('calls /gateway/ping FIRST and NEVER hits /health for on-demand gateways (zero unwanted wake)', async () => {
    const requestedPaths = [];
    const srv = http.createServer((req, res) => {
      requestedPaths.push({ url: req.url, noWake: req.headers['x-dockshift-no-wake'] });
      if (req.url === '/gateway/ping') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', service: 'mock-voicebox', on_demand: true, backend_state: 'sleeping', vram_mib: 0 }));
        return;
      }
      res.writeHead(500);
      res.end('should not wake');
    });

    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();
    try {
      const result = await probeLocalHealth(port, 1000);
      assert.equal(result?.on_demand, true);
      assert.equal(result?.backend_state, 'sleeping');
      assert.equal(result?.endpoint, '/gateway/ping');
      assert.deepEqual(requestedPaths.map((r) => r.url), ['/gateway/ping']);
      assert.equal(requestedPaths[0].noWake, '1');
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it('marks HTTP 200 health with auth_valid=false as degraded', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/gateway/ping') {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'sdk-bridge', auth_valid: false }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();
    try {
      const result = await probeLocalHealth(port, 1000);
      assert.equal(result?.healthState, 'degraded');
      assert.match(result?.healthDetail || '', /auth_valid=false/);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  });

  it('correlates multi-Basalt 1:1 VRAM, on-demand standby, startup runningCount, and NPU rows', () => {
    const raw = {
      system: {
        hostname: 'TEST-PC',
        os: 'Windows 11',
        ramUsedGb: 40,
        ramTotalGb: 64,
        nvidiaRaw:
          'NVIDIA RTX Spark N1X, 7, 1, 25000, 65536, 44.5, 2.3\n' +
          'NVIDIA NPU, 2, 0, [N/A], [N/A], 43.1, 0.0',
      },
      tasks: [
        { name: 'Basalt-Qwen', taskPath: '\\', state: 'Ready', runLevel: 'Highest', command: 'C:\\AI\\start-qwen.ps1 --port 18447', lastResult: 0 },
        { name: 'Basalt-Glimmer', taskPath: '\\', state: 'Ready', runLevel: 'Limited', command: 'C:\\AI\\start-glimmer.ps1 --port 18460', lastResult: 0 },
        { name: 'Voice-GW', taskPath: '\\', state: 'Running', runLevel: 'Limited', command: 'python.exe C:\\AI\\voice_gateway.py', lastResult: 267009 },
      ],
      startups: [
        { name: 'Talk', kind: 'registry-run', enabled: true, command: 'C:\\Apps\\KakaoTalkUI.exe', processName: 'kakaotalkui', runningCount: 1, pids: [500], ramMb: 600, commitMb: 700 },
        { name: 'Mascot', kind: 'registry-run', enabled: true, command: 'C:\\Apps\\CoolMascot-1.2.0-portable.exe', processName: 'coolmascot', runningCount: 1, pids: [600], ramMb: 120, commitMb: 140 },
      ],
      services: [],
      listeners: [
        { port: 18447, address: '127.0.0.1', pid: 1001, ppid: 901, processName: 'python.exe', command: 'python.exe serve --config qwen.json', ramMb: 100, commitMb: 150 },
        { port: 18460, address: '127.0.0.1', pid: 1002, ppid: 902, processName: 'python.exe', command: 'python.exe serve --config glimmer.json', ramMb: 80, commitMb: 220 },
        { port: 17493, address: '127.0.0.1', pid: 1003, ppid: 1, processName: 'python.exe', command: 'python.exe C:\\AI\\voice_gateway.py', ramMb: 30, commitMb: 40 },
        { port: 17494, address: '0.0.0.0', pid: 1003, ppid: 1, processName: 'python.exe', command: 'python.exe C:\\AI\\voice_gateway.py', ramMb: 30, commitMb: 40 },
        { port: 47822, address: '127.0.0.1', pid: 600, ppid: 1, processName: 'CoolMascot.exe', command: 'C:\\Temp\\CoolMascot.exe', ramMb: 120, commitMb: 140 },
      ],
      basaltStats: [
        { pid: 901, ppid: 1, ramMb: 7900, commitMb: 41000, command: 'basalt.exe --config qwen.json' },
        { pid: 902, ppid: 1, ramMb: 80, commitMb: 220, command: 'basalt.exe --config glimmer.json' },
      ],
      procTable: [
        { pid: 901, ppid: 1, name: 'basalt', ramMb: 7900, commitMb: 41000 },
        { pid: 1001, ppid: 901, name: 'python', ramMb: 100, commitMb: 150 },
        { pid: 902, ppid: 1, name: 'basalt', ramMb: 80, commitMb: 220 },
        { pid: 1002, ppid: 902, name: 'python', ramMb: 80, commitMb: 220 },
        { pid: 1003, ppid: 1, name: 'python', ramMb: 30, commitMb: 40 },
      ],
      wsl: { running: false, ramMb: 0, commitMb: 0, distros: ['* Ubuntu-24.04 Stopped 2'] },
    };

    const healthByPort = new Map([
      [18447, { service: 'basalt', model: 'Qwen-35B', loaded: true, healthState: 'ok' }],
      [18460, { service: 'basalt', model: 'Glimmer-30B', loaded: false, healthState: 'ok' }],
      [17493, { service: 'voice-gw', on_demand: true, backend_state: 'sleeping', vram_mib: 0, healthState: 'ok' }],
    ]);

    const res = correlateWindowsSnapshot(raw, healthByPort);
    assert.equal(res.system.gpuUtilPct, 7);
    assert.equal(res.system.npu?.name, 'NVIDIA NPU');

    const qwen = res.items.find((i) => i.rawName === 'Basalt-Qwen');
    const glimmer = res.items.find((i) => i.rawName === 'Basalt-Glimmer');
    const voice = res.items.find((i) => i.rawName === 'Voice-GW');
    const talk = res.items.find((i) => i.rawName === 'Talk');
    const mascot = res.items.find((i) => i.rawName === 'Mascot');
    const dupMascotListener = res.items.find((i) => i.sourceType === 'listener' && i.ports.includes(47822));

    assert.equal(qwen.modelLoaded, true);
    assert.equal(qwen.vramMb, 25000 - 3100);
    assert.equal(glimmer.modelLoaded, false);
    assert.equal(glimmer.vramMb, 0, 'unloaded Basalt must receive 0 VRAM');
    assert.equal(glimmer.status, 'standby');
    assert.equal(glimmer.supportsUnload, true);

    assert.equal(voice.supportsSleepWake, true);
    assert.equal(voice.gatewayState, 'sleeping');
    assert.equal(voice.status, 'standby');
    assert.deepEqual(voice.ports, [17493, 17494]);

    assert.equal(talk.status, 'running');
    assert.equal(mascot.status, 'running');
    assert.equal(dupMascotListener, undefined, 'portable startup app must absorb matching listener');
  });

  it('parses GPU + NPU CSV rows via parseNvidiaSmiRows', () => {
    const out = parseNvidiaSmiRows(
      'NVIDIA RTX Spark N1X, 12, 3, 24000, 65536, 46.2, 5.4\nNVIDIA NPU, 0, 0, [N/A], [N/A], 44.7, 0.0\n',
    );
    assert.equal(out.gpu.utilPct, 12);
    assert.equal(out.gpu.vramUsedMb, 24000);
    assert.equal(out.npu.name, 'NVIDIA NPU');
    assert.equal(out.npu.tempC, 44.7);

    const npuOnly = parseNvidiaSmiRows('NVIDIA NPU, 4, 0, [N/A], [N/A], 42.0, 0.1\n');
    assert.equal(npuOnly.gpu, null);
    assert.equal(npuOnly.npu?.name, 'NVIDIA NPU');
  });

  it('prevents generic host stems from absorbing unrelated listeners and preserves widest dual-bound address', () => {
    const raw = {
      system: { hostname: 'TEST-PC', os: 'Windows 11', ramUsedGb: 16, ramTotalGb: 64 },
      tasks: [
        { name: 'DualSvc', taskPath: '\\', state: 'Running', runLevel: 'Limited', command: 'python.exe C:\\Apps\\dual_srv.py --port 19001', lastResult: 267014 },
      ],
      startups: [
        { name: 'GenericPy', kind: 'registry-run', enabled: true, command: 'python.exe C:\\Apps\\worker.py', processName: 'python', runningCount: 0, pids: [], ramMb: 0, commitMb: 0 },
      ],
      services: [],
      listeners: [
        { port: 19001, address: '127.0.0.1', pid: 401, ppid: 1, processName: 'python.exe', command: 'python.exe C:\\Apps\\dual_srv.py --port 19001', ramMb: 40, commitMb: 60 },
        { port: 19001, address: '0.0.0.0', pid: 401, ppid: 1, processName: 'python.exe', command: 'python.exe C:\\Apps\\dual_srv.py --port 19001', ramMb: 40, commitMb: 60 },
        { port: 19002, address: '127.0.0.1', pid: 402, ppid: 1, processName: 'python.exe', command: 'python.exe C:\\Apps\\unrelated.py', ramMb: 50, commitMb: 70 },
      ],
      basaltStats: [],
      procTable: [],
      wsl: null,
    };
    const res = correlateWindowsSnapshot(raw, new Map());
    const gen = res.items.find((i) => i.rawName === 'GenericPy');
    const dual = res.items.find((i) => i.rawName === 'DualSvc');
    const unrelated = res.items.find((i) => i.sourceType === 'listener' && i.ports.includes(19002));
    assert.equal(gen.processName, '');
    assert.deepEqual(gen.ports, []);
    assert.ok(unrelated, 'generic python startup must not absorb unrelated python listener');
    assert.equal(dual.health, 'ok', 'task exit 267014 (terminated) must not trigger error');
    assert.deepEqual(dual.ports, [19001]);
    assert.equal(dual.listenAddresses[19001], '0.0.0.0', 'widest binding must win on dual-bound port');
  });
});
