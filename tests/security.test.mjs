import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createSessionToken,
  isAllowedHost,
  isAllowedOrigin,
  verifySessionToken,
} from '../src/security.mjs';
import { ControlEngine, psSingleQuote } from '../src/windows-control.mjs';

describe('DockShift localhost security primitives', () => {
  it('generates 64-char hex CSPRNG session tokens', () => {
    const t1 = createSessionToken();
    const t2 = createSessionToken();
    assert.match(t1, /^[a-f0-9]{64}$/);
    assert.notEqual(t1, t2);
  });

  it('allows only loopback Host headers matching expected port (DNS rebinding guard)', () => {
    assert.equal(isAllowedHost('127.0.0.1:4747', 4747), true);
    assert.equal(isAllowedHost('localhost:4747', 4747), true);
    assert.equal(isAllowedHost('[::1]:4747', 4747), true);
    assert.equal(isAllowedHost('evil.example.com:4747', 4747), false);
    assert.equal(isAllowedHost('127.0.0.1.nip.io:4747', 4747), false);
    assert.equal(isAllowedHost('127.0.0.1:9999', 4747), false);
    assert.equal(isAllowedHost('', 4747), false);
    assert.equal(isAllowedHost(undefined, 4747), false);
  });

  it('blocks cross-site Origin and Sec-Fetch-Site headers', () => {
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'http://127.0.0.1:4747', 'sec-fetch-site': 'same-origin' } }, 4747),
      true,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'http://localhost:4747', 'sec-fetch-site': 'same-origin' } }, 4747),
      true,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' } }, 4747),
      false,
    );
    assert.equal(
      isAllowedOrigin({ headers: { 'sec-fetch-site': 'cross-site' } }, 4747),
      false,
    );
    assert.equal(
      isAllowedOrigin({ headers: { origin: 'http://127.0.0.1:8080' } }, 4747),
      false,
    );
  });

  it('performs constant-time session token verification', () => {
    const tok = createSessionToken();
    assert.equal(verifySessionToken(tok, tok), true);
    assert.equal(verifySessionToken(tok.slice(0, -1) + (tok.endsWith('0') ? '1' : '0'), tok), false);
    assert.equal(verifySessionToken('', tok), false);
    assert.equal(verifySessionToken(undefined, tok), false);
  });

  it('escapes ASCII and Unicode smart quotes in psSingleQuote and guards all destructive actions on protected items', async () => {
    assert.equal(psSingleQuote("O'Brien\u2018test\u2019x"), "'O''Brien\u2018\u2018test\u2019\u2019x'");
    const ctrl = new ControlEngine({ demo: true, persistAudit: false });
    for (const act of ['stop', 'disable', 'shutdown', 'restart', 'unload', 'sleep']) {
      const r = await ctrl.executeAction(
        { id: 'service:Tailscale', displayName: 'Tailscale', protected: true },
        act,
        null,
      );
      assert.equal(r.ok, false);
      assert.equal(r.code, 'PROTECTED');
    }
  });
});
