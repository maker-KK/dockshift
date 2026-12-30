import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createDemoState } from '../src/demo-data.mjs';
import { ProfileStore } from '../src/profiles.mjs';

describe('ProfileStore & transparent mode diff planning', () => {
  it('computes accurate RAM/VRAM savings and skips protected services on mode switch', () => {
    const store = new ProfileStore(undefined, { persist: false });
    const state = createDemoState();

    const plan = store.computeModePlan('on-the-go', state.items);
    assert.equal(plan.modeId, 'on-the-go');
    assert.ok(plan.totalChanges > 0, 'Expected changes moving from Home Server to On-the-Go');
    assert.ok(plan.estRamSavedMb > 2000, 'Expected substantial RAM savings');
    assert.ok(plan.estVramSavedMb > 15000, 'Expected VRAM unload savings');

    // Protected VPN service must NEVER appear in plan actions
    const protectedAction = plan.actions.find((a) => a.itemId === 'service:Tailscale');
    assert.equal(protectedAction, undefined);

    // Loaded LLM engine should use live 'unload' instead of destructive admin stop
    const llmAction = plan.actions.find((a) => a.itemId === 'task:LocalLLM-Basalt-API');
    assert.equal(llmAction?.actionType, 'unload');
    assert.equal(llmAction?.requiresAdmin, false);

    // WSL2 should use 'shutdown'
    const wslAction = plan.actions.find((a) => a.itemId === 'wsl:Ubuntu-24.04');
    assert.equal(wslAction?.actionType, 'shutdown');
  });

  it('persists custom modes and per-item overrides safely to disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockshift-test-'));
    const storePath = path.join(tmpDir, 'profiles.json');
    try {
      const store = new ProfileStore(storePath, { persist: true });
      const custom = store.saveCustomMode({
        nameKo: '카페 코딩',
        nameEn: 'Cafe Coding',
        descKo: '최소 배터리 설정',
        overrides: { 'startup:Discord': false, 'wsl:Ubuntu-24.04': false },
      });
      assert.equal(custom.builtin, false);
      store.setItemOverride('on-the-go', 'startup:Discord', true);

      // Reload from disk in a fresh instance
      const reloaded = new ProfileStore(storePath, { persist: true });
      assert.ok(reloaded.getMode(custom.id));
      assert.equal(reloaded.getMode('on-the-go').overrides['startup:Discord'], true);

      // Deleting built-in mode throws 400
      assert.throws(() => reloaded.deleteCustomMode('home-server'), /cannot be deleted/i);

      // Deleting custom mode works
      reloaded.deleteCustomMode(custom.id);
      assert.equal(reloaded.getMode(custom.id), null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects prototype keys, persists userPausedIds, resets targetMode on delete, and skips unloaded AI items', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockshift-hard-'));
    const storePath = path.join(tmpDir, 'profiles.json');
    try {
      const store = new ProfileStore(storePath, { persist: true });
      assert.throws(() => store.setItemOverride('on-the-go', '__proto__', true), /Invalid itemId/i);
      assert.throws(() => store.setItemOverride('on-the-go', 'constructor', true), /Invalid itemId/i);

      const custom = store.saveCustomMode({
        nameKo: '서버A',
        nameEn: 'ServerA',
        overrides: { __proto__: false, constructor: false, 'task:Valid': false },
      });
      assert.equal(Object.hasOwn(custom.overrides, 'constructor'), false);
      assert.equal(custom.overrides['task:Valid'], false);

      store.updateAutoDockConfig({ targetMode: custom.id });
      store.deleteCustomMode(custom.id);
      assert.equal(store.getAutoDockConfig().targetMode, 'home-server');

      store.setUserPaused('task:PausedOne', true);
      const reloaded = new ProfileStore(storePath, { persist: true });
      assert.deepEqual(reloaded.getUserPausedIds(), ['task:PausedOne']);

      const plan = reloaded.computeModePlan('on-the-go', [
        {
          id: 'task:StandbyBasalt',
          displayName: 'Standby Basalt',
          category: 'ai-llm',
          sourceType: 'task',
          isActive: true,
          supportsUnload: true,
          modelLoaded: false,
          vramMb: 0,
          ramMb: 100,
          recommendedModes: { 'on-the-go': false },
        },
        {
          id: 'task:SleepingGw',
          displayName: 'Sleeping GW',
          category: 'ai-llm',
          sourceType: 'task',
          isActive: true,
          supportsSleepWake: true,
          gatewayState: 'sleeping',
          vramMb: 0,
          ramMb: 40,
          recommendedModes: { 'on-the-go': false },
        },
      ]);
      assert.equal(plan.actions.length, 0, 'already unloaded/sleeping AI items must not trigger admin disable');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
