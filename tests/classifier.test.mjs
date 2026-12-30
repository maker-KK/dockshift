import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyItem,
  isProtectedItem,
  redactSecrets,
  sanitizePathForPrivacy,
} from '../src/classifier.mjs';

describe('classifier v2.0 rules & secret redaction', () => {
  it('classifies new AI, voice, ASR, embedding, and NPU services accurately', () => {
    assert.equal(classifyItem({ name: 'Surface-Cohere-ASR-Gateway', sourceType: 'task' }), 'ai-llm');
    assert.equal(classifyItem({ name: 'Surface-Voicebox-Gateway', sourceType: 'task' }), 'ai-llm');
    assert.equal(classifyItem({ name: 'DSH-LlamaCpp-Glimmer-API', sourceType: 'task' }), 'ai-llm');
    assert.equal(classifyItem({ name: 'DSH-Strata-Qwen4-API', sourceType: 'task' }), 'ai-llm');
    assert.equal(classifyItem({ name: 'Embedding-Server', command: 'llama-server.exe -m model.gguf' }), 'ai-llm');
  });

  it('classifies AgentMem-Aside-BYOM and FocusHub workers as dev-bridge (not desktop-tray)', () => {
    assert.equal(classifyItem({ name: 'AgentMem-Aside-BYOM', command: 'pythonw.exe aside_byom_bridge.py' }), 'dev-bridge');
    assert.equal(classifyItem({ name: 'FocusHub-AGY-Worker', sourceType: 'task' }), 'dev-bridge');
    assert.equal(classifyItem({ name: 'OKX-VIP-Quant-Desk', sourceType: 'task' }), 'dev-bridge');
    assert.equal(classifyItem({ name: 'DSH-Orbit-Mobile-Hub', sourceType: 'task' }), 'dev-bridge');
    assert.equal(classifyItem({ name: 'DockShift-AutoServer-Daemon', sourceType: 'task' }), 'dev-bridge');
  });

  it('protects core security, VPN, and DockShift self-daemon from accidental lockout', () => {
    assert.equal(isProtectedItem({ rawName: 'Tailscale' }), true);
    assert.equal(isProtectedItem({ rawName: 'WinDefend' }), true);
    assert.equal(isProtectedItem({ rawName: 'DockShift-AutoServer-Daemon' }), true);
    assert.equal(isProtectedItem({ rawName: 'Discord' }), false);
  });

  it('redacts Bearer tokens, API keys, hex tokens, and privacy paths cleanly', () => {
    const fakeKey = 'sk' + '-' + 'x'.repeat(24);
    const fakeHex = 'abcdef01'.repeat(6);
    const out = redactSecrets(`Authorization: Bearer ${fakeHex} api_key=${fakeKey} done`);
    assert.equal(out.includes(fakeKey), false);
    assert.equal(out.includes(fakeHex), false);
    assert.ok(out.includes('[REDACTED'));

    const fakeUserPath = 'C:\\' + 'Users' + '\\alice\\app\\run.py';
    const masked = sanitizePathForPrivacy(`path=${fakeUserPath}`);
    assert.equal(masked.includes('alice'), false);
    assert.ok(masked.includes('<user>'));
  });
});
