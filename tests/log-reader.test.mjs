import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { discoverLogFilesForItem, readSafeLogTail } from '../src/log-reader.mjs';

describe('log-reader security & secret redaction', () => {
  it('discovers recent logs, tails safely, and redacts secrets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-logs-'));
    try {
      const logFile = path.join(tmpDir, 'service.log');
      const tokenFile = path.join(tmpDir, '.gateway_token');
      const secretVal = 'sk' + '-' + 'z'.repeat(24);
      const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);
      lines.push(`auth header Bearer ${'abcdef12'.repeat(5)} api_key=${secretVal}`);
      fs.writeFileSync(logFile, lines.join('\n'), 'utf8');
      fs.writeFileSync(tokenFile, 'super-secret-token', 'utf8');

      const discovered = discoverLogFilesForItem({
        command: `python.exe "${path.join(tmpDir, 'service.py')}"`,
        logPaths: [logFile, tokenFile],
      });
      assert.equal(discovered.length, 1);
      assert.equal(discovered[0].name, 'service.log');

      const tail = readSafeLogTail(logFile, { allowedRoots: [tmpDir], maxLines: 10 });
      assert.equal(tail.lines.length, 10);
      assert.equal(tail.truncated, true);
      const lastLine = tail.lines[tail.lines.length - 1];
      assert.equal(lastLine.includes(secretVal), false);
      assert.ok(lastLine.includes('[REDACTED'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks sensitive filenames, disallowed extensions, and outside-root paths', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-logs-sec-'));
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-logs-out-'));
    try {
      const envFile = path.join(tmpDir, '.env');
      const tokenFile = path.join(tmpDir, 'api_token');
      const outsideLog = path.join(otherDir, 'secret.log');
      const normalOutside = path.join(otherDir, 'app.log');
      fs.writeFileSync(envFile, 'A=1', 'utf8');
      fs.writeFileSync(tokenFile, 'tok', 'utf8');
      fs.writeFileSync(outsideLog, 'hi', 'utf8');
      fs.writeFileSync(normalOutside, 'outside', 'utf8');

      assert.throws(() => readSafeLogTail(envFile, { allowedRoots: [tmpDir] }), /blocked/i);
      assert.throws(() => readSafeLogTail(tokenFile, { allowedRoots: [tmpDir] }), /blocked/i);
      assert.throws(() => readSafeLogTail(outsideLog, { allowedRoots: [tmpDir] }), /blocked/i);
      assert.throws(() => readSafeLogTail(normalOutside, { allowedRoots: [tmpDir] }), /outside allowed/i);
      assert.throws(() => readSafeLogTail(path.join(tmpDir, '..', 'outside.log'), { allowedRoots: [tmpDir] }), /not found|outside/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('rejects .txt files, forbidden dirs, broad roots, and NaN maxLines', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-logs-hard-'));
    const sshDir = path.join(tmpDir, '.ssh');
    try {
      fs.mkdirSync(sshDir, { recursive: true });
      const txtFile = path.join(tmpDir, 'notes.txt');
      const sshLog = path.join(sshDir, 'debug.log');
      const appLog = path.join(tmpDir, 'app.log');
      fs.writeFileSync(txtFile, 'plain text', 'utf8');
      fs.writeFileSync(sshLog, 'ssh', 'utf8');
      fs.writeFileSync(appLog, Array.from({ length: 40 }, (_, i) => `row-${i}`).join('\n'), 'utf8');

      assert.throws(() => readSafeLogTail(txtFile, { allowedRoots: [tmpDir] }), /blocked|extension/i);
      assert.throws(() => readSafeLogTail(sshLog, { allowedRoots: [tmpDir] }), /blocked/i);
      const tail = readSafeLogTail(appLog, { allowedRoots: [tmpDir], maxLines: 'abc' });
      assert.ok(tail.lines.length <= 40 && tail.lines.length >= 1);
      const discovered = discoverLogFilesForItem({
        command: `python.exe "${path.join(tmpDir, 'app.py')}"`,
        logPaths: [txtFile, sshLog, appLog],
      });
      assert.deepEqual(discovered.map((d) => d.name), ['app.log']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
