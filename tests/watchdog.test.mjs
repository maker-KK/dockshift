import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ProfileStore } from '../src/profiles.mjs';
import { DesktopNotifier, ServiceWatchdog } from '../src/watchdog.mjs';

describe('ServiceWatchdog auto-heal & DesktopNotifier cooldown', () => {
  it('auto-restarts opted-in dropped service, skips user-paused, and trips circuit breaker after 3 restarts', async () => {
    const store = new ProfileStore(undefined, { persist: false });
    store.updateWatchdogConfig({
      autoHealEnabled: true,
      desktopNotifyEnabled: true,
      watchedItemIds: ['task:Core-Hub', 'task:Paused-Hub'],
      maxRestartsPerWindow: 3,
      windowMs: 900_000,
    });

    const restarted = [];
    const notifications = [];
    let fakeNow = 1_000_000;

    const mockControl = {
      async executeAction(item, action) {
        restarted.push({ id: item.id, action, at: fakeNow });
        return { ok: true, message: 'restarted' };
      },
    };
    const notifier = new DesktopNotifier({
      cooldownMs: 600_000,
      nowFn: () => fakeNow,
      sendFn: async (rec) => notifications.push(rec),
    });

    const wd = new ServiceWatchdog({
      profileStore: store,
      control: mockControl,
      notifier,
      nowFn: () => fakeNow,
    });

    // Baseline running state
    await wd.evaluate({
      items: [
        { id: 'task:Core-Hub', displayName: 'Core Hub', status: 'running', health: 'ok' },
        { id: 'task:Paused-Hub', displayName: 'Paused Hub', status: 'running', health: 'ok' },
      ],
    });

    // Mark Paused-Hub as intentionally paused by user
    wd.markUserPaused('task:Paused-Hub');

    // Crash both -> only Core-Hub should restart (#1)
    fakeNow += 5_000;
    await wd.evaluate({
      items: [
        { id: 'task:Core-Hub', displayName: 'Core Hub', status: 'stopped', health: 'error' },
        { id: 'task:Paused-Hub', displayName: 'Paused Hub', status: 'stopped', health: 'ok' },
      ],
    });
    assert.equal(restarted.length, 1);
    assert.equal(restarted[0].id, 'task:Core-Hub');

    // Cycle back running then crash again -> #2 (must wait 30s backoff, not fire at 20s)
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'running', health: 'ok' }] });
    fakeNow += 20_000;
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'stopped', health: 'error' }] });
    assert.equal(restarted.length, 1, '2nd restart must wait for 30s backoff');
    fakeNow += 15_000;
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'stopped', health: 'error' }] });
    assert.equal(restarted.length, 2);

    // #3 (must wait 60s backoff)
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'running', health: 'ok' }] });
    fakeNow += 65_000;
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'stopped', health: 'error' }] });
    assert.equal(restarted.length, 3);

    // #4 should hit circuit breaker (no restart)
    await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'running', health: 'ok' }] });
    fakeNow += 190_000;
    const fourth = await wd.evaluate({ items: [{ id: 'task:Core-Hub', displayName: 'Core Hub', status: 'stopped', health: 'error' }] });
    assert.equal(restarted.length, 3);
    assert.equal(fourth[0].action, 'circuit-open');
    assert.ok(notifications.length >= 1);
    assert.deepEqual(store.getUserPausedIds(), ['task:Paused-Hub']);

    // Disabled task must never auto-restart
    store.updateWatchdogConfig({ watchedItemIds: ['task:Disabled-Hub'] });
    await wd.evaluate({ items: [{ id: 'task:Disabled-Hub', displayName: 'Disabled', status: 'running', health: 'ok' }] });
    fakeNow += 10_000;
    await wd.evaluate({ items: [{ id: 'task:Disabled-Hub', displayName: 'Disabled', status: 'disabled', health: 'ok' }] });
    assert.equal(restarted.length, 3);
  });

  it('enforces desktop notification cooldown per alert key', async () => {
    const sent = [];
    let now = 10_000;
    const notifier = new DesktopNotifier({
      cooldownMs: 600_000,
      nowFn: () => now,
      sendFn: async (rec) => sent.push(rec),
    });

    const r1 = await notifier.notify({ key: 'disk', title: 'Disk', body: '90%' });
    const r2 = await notifier.notify({ key: 'disk', title: 'Disk', body: '91%' });
    now += 601_000;
    const r3 = await notifier.notify({ key: 'disk', title: 'Disk', body: '92%' });

    assert.equal(r1.sent, true);
    assert.equal(r2.sent, false);
    assert.equal(r2.reason, 'cooldown');
    assert.equal(r3.sent, true);
    assert.equal(sent.length, 2);
  });
});
