import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { AutoDockWatcher, matchHdmiDisplay, probeDockSensorsWindows } from '../src/autodock.mjs';
import { createDockShiftServer } from '../src/http-server.mjs';
import { ProfileStore } from '../src/profiles.mjs';

const DUMMY_DISPLAYS = [
  { instance: 'DISPLAY\\LGD0001\\0', tech: 11, isHdmi: false, isInternal: true, mfr: 'LGD', name: 'Panel', product: '0001' },
  { instance: 'DISPLAY\\DUM4K01\\UID4352_0', tech: 5, isHdmi: true, isInternal: false, mfr: 'HDM', name: '4K Dummy', product: '4K01' },
];

const REAL_HDMI_ONLY = [
  { instance: 'DISPLAY\\LGD0001\\0', tech: 11, isHdmi: false, isInternal: true, mfr: 'LGD', name: 'Panel', product: '0001' },
  { instance: 'DISPLAY\\MON9999\\UID4352_0', tech: 5, isHdmi: true, isInternal: false, mfr: 'MON', name: 'Office 27', product: '9999' },
];

describe('AutoDockWatcher 5-minute AC + HDMI + Idle state machine', () => {
  it('matches HDMI displays accurately with and without EDID filter', () => {
    assert.ok(matchHdmiDisplay(DUMMY_DISPLAYS, ''));
    assert.ok(matchHdmiDisplay(DUMMY_DISPLAYS, 'DUM4K01'));
    assert.equal(matchHdmiDisplay(REAL_HDMI_ONLY, 'DUM4K01'), null);
    assert.equal(matchHdmiDisplay([DUMMY_DISPLAYS[0]], ''), null);
  });

  it('triggers target mode only when AC + HDMI dummy stay connected AND idle >= 300s', async () => {
    const store = new ProfileStore(undefined, { persist: false });
    store.setActiveMode('on-the-go');
    store.updateAutoDockConfig({
      enabled: true,
      requireAc: true,
      requireHdmi: true,
      displayFilter: 'DUM4K01',
      delaySeconds: 300,
      requireIdle: true,
      targetMode: 'home-server',
    });

    let fakeNow = 1_000_000;
    let currentSensors = { onAc: true, batteryPct: 80, idleSec: 0, displays: DUMMY_DISPLAYS };
    const triggers = [];

    const watcher = new AutoDockWatcher({
      profileStore: store,
      nowFn: () => fakeNow,
      sensorFn: async () => currentSensors,
      onTriggerMode: async (modeId, meta) => {
        triggers.push({ modeId, meta });
        store.setActiveMode(modeId);
      },
    });

    // t = 0s: plugged in, active user input -> countdown starts (300s remaining)
    let st = await watcher.tick();
    assert.equal(st.phase, 'countdown');
    assert.equal(st.remainingSec, 300);
    assert.equal(triggers.length, 0);

    // t = 240s: 4 min docked, 4 min idle -> still waiting (60s remaining)
    fakeNow += 240_000;
    currentSensors = { ...currentSensors, idleSec: 240 };
    st = await watcher.tick();
    assert.equal(st.phase, 'countdown');
    assert.equal(st.remainingSec, 60);
    assert.equal(triggers.length, 0);

    // t = 310s: docked 5m10s, BUT user moved mouse 20s ago -> MUST NOT trigger!
    fakeNow += 70_000;
    currentSensors = { ...currentSensors, idleSec: 20 };
    st = await watcher.tick();
    assert.equal(st.phase, 'countdown');
    assert.equal(st.remainingSec, 280);
    assert.equal(triggers.length, 0);

    // t = 610s: user stepped away for full 300s -> TRIGGERS home-server!
    fakeNow += 300_000;
    currentSensors = { ...currentSensors, idleSec: 305 };
    st = await watcher.tick();
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0].modeId, 'home-server');
    assert.equal(st.phase, 'active-in-target');

    // Subsequent tick while still docked -> does NOT re-trigger
    fakeNow += 360_000;
    currentSensors = { ...currentSensors, idleSec: 665 };
    await watcher.tick();
    assert.equal(triggers.length, 1);
  });

  it('resets countdown if HDMI dummy is unplugged or wrong monitor is attached', async () => {
    const store = new ProfileStore(undefined, { persist: false });
    store.setActiveMode('on-the-go');
    store.updateAutoDockConfig({
      enabled: true,
      displayFilter: 'DUM4K01',
      delaySeconds: 300,
    });

    let fakeNow = 5_000_000;
    let sensors = { onAc: true, batteryPct: 90, idleSec: 250, displays: DUMMY_DISPLAYS };
    const triggers = [];

    const watcher = new AutoDockWatcher({
      profileStore: store,
      nowFn: () => fakeNow,
      sensorFn: async () => sensors,
      onTriggerMode: async (m) => triggers.push(m),
    });

    await watcher.tick();
    fakeNow += 250_000;
    let st = await watcher.tick();
    assert.equal(st.remainingSec, 50);

    // Unplug dummy plug -> real monitor only -> countdown resets completely
    fakeNow += 10_000;
    sensors = { onAc: true, batteryPct: 90, idleSec: 260, displays: REAL_HDMI_ONLY };
    st = await watcher.tick();
    assert.equal(st.phase, 'waiting-hardware');
    assert.equal(st.conditionsMet, false);
    assert.equal(triggers.length, 0);

    // Plug dummy plug back in -> stability timer restarts from 0 even if idleSec is high
    fakeNow += 10_000;
    sensors = { onAc: true, batteryPct: 90, idleSec: 400, displays: DUMMY_DISPLAYS };
    st = await watcher.tick();
    assert.equal(st.phase, 'countdown');
    assert.equal(st.effectiveElapsedSec, 0);
    assert.equal(st.remainingSec, 300);
    assert.equal(triggers.length, 0);
  });

  it('exposes /api/autodock GET & CSRF-protected POST endpoints on HTTP server', async () => {
    const srv = createDockShiftServer({ port: 0, demo: true, persistProfiles: false, autoDockIntervalMs: 60000 });
    const info = await srv.listen();
    try {
      const req = (method, path, headers = {}, body = null) =>
        new Promise((resolve, reject) => {
          const payload = body ? JSON.stringify(body) : null;
          const r = http.request(
            {
              host: '127.0.0.1',
              port: info.port,
              method,
              path,
              headers: {
                Host: `127.0.0.1:${info.port}`,
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...headers,
              },
            },
            (res) => {
              let d = '';
              res.on('data', (c) => (d += c));
              res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(d) }));
            },
          );
          r.on('error', reject);
          if (payload) r.write(payload);
          r.end();
        });

      const getRes = await req('GET', '/api/autodock');
      assert.equal(getRes.status, 200);
      assert.equal(getRes.json.autoDock.config.delaySeconds, 300);

      // Missing CSRF token rejected
      const unauth = await req('POST', '/api/autodock', {}, { enabled: true });
      assert.equal(unauth.status, 401);

      // Valid CSRF updates config
      const okRes = await req(
        'POST',
        '/api/autodock',
        { Origin: `http://127.0.0.1:${info.port}`, 'X-DockShift-Token': info.token },
        { enabled: true, delaySeconds: 180, displayFilter: 'DUM4K01' },
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.json.autoDock.config.enabled, true);
      assert.equal(okRes.json.autoDock.config.delaySeconds, 180);
      assert.equal(okRes.json.autoDock.config.displayFilter, 'DUM4K01');
    } finally {
      await srv.close();
    }
  });

  it('probes live Windows sensors cleanly without Add-Type compiler errors', { skip: process.platform !== 'win32' }, async () => {
    const sensors = await probeDockSensorsWindows();
    assert.equal(typeof sensors.onAc, 'boolean');
    assert.equal(typeof sensors.idleSec, 'number');
    assert.ok(Number.isFinite(sensors.idleSec) && sensors.idleSec >= 0);
    assert.ok(Array.isArray(sensors.displays));
  });
});
