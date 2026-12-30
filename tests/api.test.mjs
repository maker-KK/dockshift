import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createDockShiftServer } from '../src/http-server.mjs';

function rawRequest({ port, method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers,
    };
    if (payload != null) {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: reqHeaders }, (res) => {
      let data = '';
      res.on('data', (c) => {
        data += c;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch {
          // non-JSON response
        }
        resolve({ status: res.statusCode, headers: res.headers, text: data, json });
      });
    });
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

describe('DockShift HTTP API end-to-end (demo mode)', () => {
  let instance;
  let port;
  let token;

  before(async () => {
    instance = createDockShiftServer({ port: 0, demo: true, persistProfiles: false });
    const info = await instance.listen();
    port = info.port;
    token = info.token;
  });

  after(async () => {
    if (instance) await instance.close();
  });

  it('serves hardened HTML with injected session token and security headers', async () => {
    const res = await rawRequest({ port, path: '/' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.match(res.headers['content-security-policy'], /object-src 'none'/);
    assert.ok(res.text.includes(`content="${token}"`), 'CSRF meta token must be injected');

    if (process.platform === 'win32') {
      const upper = await rawRequest({ port, path: '/INDEX.HTML' });
      assert.equal(upper.status, 200);
      assert.match(upper.headers['content-security-policy'], /object-src 'none'/);
    }
  });

  it('rejects cross-site Origin on GET /api/* routes', async () => {
    const res = await rawRequest({
      port,
      path: '/api/state',
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(res.status, 403);
  });

  it('rejects DNS rebinding Host headers with 403', async () => {
    const res = await rawRequest({ port, path: '/api/health', headers: { Host: 'evil.local:4747' } });
    assert.equal(res.status, 403);
  });

  it('rejects cross-site Origin mutations with 403 and missing token with 401', async () => {
    const crossSite = await rawRequest({
      port,
      method: 'POST',
      path: '/api/refresh',
      headers: { Origin: 'https://evil.example', 'X-DockShift-Token': token },
    });
    assert.equal(crossSite.status, 403);

    const noToken = await rawRequest({
      port,
      method: 'POST',
      path: '/api/refresh',
      headers: { Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(noToken.status, 401);
  });

  it('blocks path traversal attempts on static routes', async () => {
    const res = await rawRequest({ port, path: '/..%2F..%2Fpackage.json' });
    assert.ok(res.status === 403 || res.status === 404);
  });

  it('returns live demo inventory and supports unload, toggle, protected guard, and mode switch', async () => {
    const stateRes = await rawRequest({ port, path: '/api/state' });
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.json.mode, 'demo');
    assert.ok(stateRes.json.items.length >= 10);

    const authHeaders = {
      Origin: `http://127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'same-origin',
      'X-DockShift-Token': token,
    };

    // Unload VRAM on Basalt LLM item
    const unloadRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/action',
      headers: authHeaders,
      body: { itemId: 'task:LocalLLM-Basalt-API', action: 'unload' },
    });
    assert.equal(unloadRes.status, 200);
    assert.equal(unloadRes.json.result.ok, true);
    const llmAfter = unloadRes.json.state.items.find((i) => i.id === 'task:LocalLLM-Basalt-API');
    assert.equal(llmAfter.vramMb, 0);
    assert.equal(llmAfter.status, 'standby');

    // Refuses to stop protected core VPN service
    const protRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/action',
      headers: authHeaders,
      body: { itemId: 'service:Tailscale', action: 'stop' },
    });
    assert.equal(protRes.status, 409);
    assert.equal(protRes.json.result.code, 'PROTECTED');

    // Mode plan + selective apply
    const planRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/mode/plan',
      headers: authHeaders,
      body: { modeId: 'on-the-go' },
    });
    assert.equal(planRes.status, 200);
    assert.ok(planRes.json.plan.actions.length > 0);

    const applyRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/mode/apply',
      headers: authHeaders,
      body: { modeId: 'on-the-go' },
    });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.json.state.profiles.activeMode, 'on-the-go');
    assert.ok(applyRes.json.appliedCount > 0);
    assert.ok(applyRes.json.state.auditLog.length >= 3);

    // Custom mode create & delete
    const createCustom = await rawRequest({
      port,
      method: 'POST',
      path: '/api/profiles/custom',
      headers: authHeaders,
      body: { nameKo: '여행 모드', nameEn: 'Travel Mode', overrides: { 'startup:Discord': false } },
    });
    assert.equal(createCustom.status, 200);
    const createdId = createCustom.json.mode.id;
    assert.ok(createdId);

    const delCustom = await rawRequest({
      port,
      method: 'DELETE',
      path: '/api/profiles/custom',
      headers: authHeaders,
      body: { modeId: createdId },
    });
    assert.equal(delCustom.status, 200);
    assert.equal(delCustom.json.profiles.modes.some((m) => m.id === createdId), false);
  });

  it('exposes v2.0 telemetry, alerts, network audit, logs, watchdog, sleep/wake/restart, export, and SSE stream', async () => {
    const authHeaders = {
      Origin: `http://127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'same-origin',
      'X-DockShift-Token': token,
    };

    const tel = await rawRequest({ port, path: '/api/telemetry' });
    assert.equal(tel.status, 200);
    assert.ok(Array.isArray(tel.json.recent) && tel.json.recent.length > 0);

    const net = await rawRequest({ port, path: '/api/network' });
    assert.equal(net.status, 200);
    assert.equal(net.json.summary.danglingServe, 1);

    const alerts = await rawRequest({ port, path: '/api/alerts' });
    assert.equal(alerts.status, 200);
    assert.ok(alerts.json.counts.active >= 2);

    const firstAlertId = alerts.json.alerts[0].id;
    const dismissRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/alerts/dismiss',
      headers: authHeaders,
      body: { alertId: firstAlertId },
    });
    assert.equal(dismissRes.status, 200);
    assert.equal(dismissRes.json.alerts.find((a) => a.id === firstAlertId).dismissed, true);

    const logs = await rawRequest({ port, path: '/api/logs?itemId=task:Voice-TTS-Gateway&lines=20' });
    assert.equal(logs.status, 200);
    assert.ok(Array.isArray(logs.json.lines) && logs.json.lines.length > 0);

    const wakeRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/action',
      headers: authHeaders,
      body: { itemId: 'task:Voice-TTS-Gateway', action: 'wake' },
    });
    assert.equal(wakeRes.status, 200);
    assert.equal(wakeRes.json.state.items.find((i) => i.id === 'task:Voice-TTS-Gateway').gatewayState, 'running');

    const sleepRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/action',
      headers: authHeaders,
      body: { itemId: 'task:Voice-TTS-Gateway', action: 'sleep' },
    });
    assert.equal(sleepRes.status, 200);
    assert.equal(sleepRes.json.state.items.find((i) => i.id === 'task:Voice-TTS-Gateway').gatewayState, 'sleeping');

    const wdRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/watchdog',
      headers: authHeaders,
      body: { autoHealEnabled: true, toggleItemId: 'task:Mobile-Remote-Hub', watched: true },
    });
    assert.equal(wdRes.status, 200);
    assert.equal(wdRes.json.config.autoHealEnabled, true);
    assert.ok(wdRes.json.config.watchedItemIds.includes('task:Mobile-Remote-Hub'));

    const notifyRes = await rawRequest({
      port,
      method: 'POST',
      path: '/api/notify/test',
      headers: authHeaders,
      body: {},
    });
    assert.equal(notifyRes.status, 200);
    assert.equal(notifyRes.json.sent, true);

    const diag = await rawRequest({ port, path: '/api/export/diagnostics' });
    assert.equal(diag.status, 200);
    assert.equal(diag.json.system.hostname, 'HOST-REDACTED');

    const badSelect = await rawRequest({
      port,
      method: 'POST',
      path: '/api/mode/apply',
      headers: authHeaders,
      body: { modeId: 'on-the-go', selectedItemIds: 'not-an-array' },
    });
    assert.equal(badSelect.status, 400);

    // Verify SSE /api/stream emits initial telemetry & alerts frames
    const sseChunk = await new Promise((resolve, reject) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/api/stream',
          headers: { Host: `127.0.0.1:${port}`, Accept: 'text/event-stream' },
        },
        (res) => {
          let buf = '';
          res.on('data', (c) => {
            buf += c.toString('utf8');
            if (buf.includes('event: alerts')) {
              res.destroy();
              resolve(buf);
            }
          });
        },
      );
      req.on('error', reject);
      setTimeout(() => {
        req.destroy();
        reject(new Error('SSE stream timed out'));
      }, 3000);
    });
    assert.match(sseChunk, /event: telemetry/);
    assert.match(sseChunk, /event: alerts/);
  });
});

if (process.platform === 'win32') {
  describe('DockShift hardened live-mode API guards (injected probe)', () => {
    let instance;
    let port;
    let token;
    let tmpDir;
    let otherDir;
    let allowedLog;
    let forbiddenLog;
    let probeCalls = 0;

    before(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-api-live-'));
      otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-api-other-'));
      allowedLog = path.join(tmpDir, 'svc.log');
      forbiddenLog = path.join(otherDir, 'other.log');
      fs.writeFileSync(allowedLog, 'ok line 1\nok line 2\n', 'utf8');
      fs.writeFileSync(forbiddenLog, 'nope\n', 'utf8');

      const fakeSecret = 'sk' + '-' + 'q'.repeat(24);
      instance = createDockShiftServer({
        port: 0,
        demo: false,
        persistProfiles: false,
        persistAudit: false,
        serveProbeFn: async () => [],
        probeFn: async () => {
          probeCalls++;
          await new Promise((r) => setTimeout(r, 25));
          return {
            mode: 'live',
            capturedAt: new Date().toISOString(),
            system: { hostname: 'SECRET-HOST', os: 'Windows', ramUsedGb: 10, ramTotalGb: 32, diskUsedGb: 50, diskTotalGb: 100 },
            items: [
              {
                id: 'task:DemoSvc',
                rawName: 'DemoSvc',
                name: 'DemoSvc',
                displayName: `DemoSvc (${fakeSecret})`,
                sourceType: 'task',
                status: 'running',
                health: 'ok',
                healthState: 'ok',
                healthDetail: `token=${fakeSecret}`,
                isActive: true,
                enabledAtBoot: true,
                requiresAdmin: false,
                protected: false,
                ramMb: 100,
                vramMb: 0,
                ports: [19999],
                listenAddresses: { 19999: '127.0.0.1' },
                pids: [],
                logPaths: [allowedLog],
                command: `python.exe "${path.join(tmpDir, 'svc.py')}" --key ${fakeSecret}`,
                category: 'dev-bridge',
                recommendedModes: { 'home-server': true, 'on-the-go': false },
              },
            ],
            listeners: [],
          };
        },
      });
      const info = await instance.listen();
      port = info.port;
      token = info.token;
    });

    after(async () => {
      if (instance) await instance.close();
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
      if (otherDir) fs.rmSync(otherDir, { recursive: true, force: true });
    });

    it('enforces /api/logs allowlist, scrubs diagnostics, and runs fresh probe on refresh', async () => {
      // Wait for initial probe
      const st = await rawRequest({ port, path: '/api/state' });
      assert.equal(st.status, 200);
      assert.equal(st.json.items[0].command.includes('REDACTED'), true);

      const okLog = await rawRequest({ port, path: '/api/logs?itemId=task:DemoSvc&fileIndex=0&mask=1' });
      assert.equal(okLog.status, 200);
      assert.equal(okLog.json.lines.length, 2);

      const badPath = await rawRequest({
        port,
        path: `/api/logs?itemId=task:DemoSvc&file=${encodeURIComponent(forbiddenLog)}`,
      });
      assert.equal(badPath.status, 403);

      const badIdx = await rawRequest({ port, path: '/api/logs?itemId=task:DemoSvc&fileIndex=5' });
      assert.equal(badIdx.status, 403);

      const diag = await rawRequest({ port, path: '/api/export/diagnostics' });
      assert.equal(diag.status, 200);
      assert.equal(diag.text.includes('q'.repeat(24)), false);

      const beforeCalls = probeCalls;
      const authHeaders = {
        Origin: `http://127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        'X-DockShift-Token': token,
      };
      const r1 = await rawRequest({ port, method: 'POST', path: '/api/refresh', headers: authHeaders, body: {} });
      assert.equal(r1.status, 200);
      assert.ok(probeCalls > beforeCalls);
    });
  });
}
