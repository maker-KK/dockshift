import assert from 'node:assert/strict';
import http from 'node:http';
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
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.ok(res.text.includes(`content="${token}"`), 'CSRF meta token must be injected');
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
});
