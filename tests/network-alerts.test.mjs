import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateAlerts } from '../src/alerts.mjs';
import { auditNetworkExposure, parseTailscaleServeStatus } from '../src/network-audit.mjs';

describe('network-audit & proactive anomaly alerts', () => {
  it('parses Tailscale Serve status and detects dangling proxies accurately', () => {
    const sample = `
https://demo-node.example.test (tailnet only)
|-- / proxy http://127.0.0.1:9119

https://demo-node.example.test:8443 (tailnet only)
|-- / proxy http://127.0.0.1:18434

https://demo-node.example.test:8493 (tailnet only)
|-- / proxy http://127.0.0.1:17494
`;
    const entries = parseTailscaleServeStatus(sample);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].externalPort, 443);
    assert.equal(entries[0].targetPort, 9119);
    assert.equal(entries[1].externalPort, 8443);

    const audit = auditNetworkExposure({
      serveEntries: entries,
      listeners: [
        { port: 18434, address: '127.0.0.1', pid: 10, processName: 'llama-server.exe' },
        { port: 17494, address: '0.0.0.0', pid: 20, processName: 'python.exe' },
      ],
      items: [
        { id: 'task:Router', displayName: 'Llama Router', ports: [18434], health: 'ok' },
        { id: 'task:Voice', displayName: 'Voice GW', ports: [17494], health: 'ok' },
      ],
    });

    assert.equal(audit.summary.totalServe, 3);
    assert.equal(audit.summary.danglingServe, 1);
    assert.equal(audit.summary.wildcardListeners, 1);
    assert.equal(audit.serveEntries[0].status, 'dangling');
    assert.equal(audit.serveEntries[1].status, 'healthy');
    assert.equal(audit.serveEntries[1].matchedItemId, 'task:Router');
  });

  it('triggers disk critical, RAM spike, dangling proxy, degraded health, and respects dismissed IDs', () => {
    const baseTs = 1_000_000;
    const res = evaluateAlerts({
      system: {
        diskUsedGb: 910,
        diskTotalGb: 1000,
        ramUsedGb: 50,
        ramTotalGb: 64,
        commitUsedGb: 60,
        commitTotalGb: 100,
        vramUsedMb: 24000,
        vramTotalMb: 65536,
        gpuTempC: 48,
      },
      items: [
        { id: 'task:Bad', displayName: 'Broken Task', sourceType: 'task', status: 'running', health: 'error', lastExitCode: 2 },
        { id: 'task:Deg', displayName: 'Auth Bridge', sourceType: 'task', status: 'running', healthState: 'degraded', healthDetail: 'auth_valid=false' },
      ],
      network: {
        serveEntries: [{ externalPort: 443, mountPath: '/', targetPort: 9119, status: 'dangling' }],
        listeners: [{ port: 14430, bindingScope: 'wildcard', health: 'warning', processName: 'nosstarter.npe' }],
      },
      telemetryHistory: [
        { ts: baseTs, ramPct: 60 },
        { ts: baseTs + 30000, ramPct: 62 },
        { ts: baseTs + 60000, ramPct: 65 },
        { ts: baseTs + 90000, ramPct: 69 },
        { ts: baseTs + 120000, ramPct: 72 },
        { ts: baseTs + 150000, ramPct: 74 },
      ],
      dismissedIds: ['disk_high:critical'],
    });

    const codes = new Set(res.alerts.map((a) => a.code));
    assert.equal(codes.has('disk_high'), true);
    assert.equal(codes.has('ram_spike'), true);
    assert.equal(codes.has('dangling_proxy'), true);
    assert.equal(codes.has('task_error'), true);
    assert.equal(codes.has('health_degraded'), true);
    assert.equal(codes.has('lan_exposed_warning'), true);

    const diskAlert = res.alerts.find((a) => a.id === 'disk_high:critical');
    assert.equal(diskAlert.dismissed, true);
    assert.equal(res.counts.active, res.counts.total - 1);
  });

  it('handles bracketed IPv6 targets, dual-binding wildcard priority, and external proxy targets', () => {
    const sample = `
https://node.example.test (tailnet only)
|-- / proxy http://[::1]:18080

https://node.example.test:8444 (tailnet only)
|-- / proxy http://example.org:9000
`;
    const entries = parseTailscaleServeStatus(sample);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].targetHost, '::1');
    assert.equal(entries[0].targetPort, 18080);

    const audit = auditNetworkExposure({
      serveEntries: entries,
      listeners: [
        { port: 18080, address: '127.0.0.1', pid: 10, processName: 'app.exe' },
        { port: 18080, address: '0.0.0.0', pid: 10, processName: 'app.exe' },
      ],
      items: [{ id: 'task:App', displayName: 'App', ports: [18080], health: 'ok' }],
    });
    assert.equal(audit.serveEntries[0].status, 'healthy');
    assert.equal(audit.serveEntries[1].status, 'external');
    assert.equal(audit.summary.wildcardListeners, 1, '0.0.0.0 must not be masked by 127.0.0.1');
  });
});
