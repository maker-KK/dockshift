#!/usr/bin/env node
/**
 * Generic OPSEC & leak scanner for public repository hygiene.
 * Checks all source/doc files for private tailnet IPs, *.ts.net hostnames,
 * hardcoded local user paths, private RFC1918 LAN IPs, and API key patterns.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store']);
const SKIP_FILES = new Set(['tests/opsec-scan.mjs']);
const TEXT_EXTS = new Set(['.js', '.mjs', '.cjs', '.json', '.html', '.css', '.md', '.ps1', '.txt', '.yml', '.yaml', '.svg']);

const RULES = [
  { name: 'Tailscale / CGNAT IP', re: /\b100\.(?:[6-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g },
  { name: 'Tailnet *.ts.net hostname', re: /\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/gi },
  { name: 'Hardcoded Windows user path', re: /[A-Za-z]:\\Users\\(?!<user>)[A-Za-z0-9._-]+/g },
  { name: 'Hardcoded POSIX home path', re: /(?:\/Users\/|\/home\/)(?!<user>)[A-Za-z0-9._-]+/g },
  { name: 'Private LAN IPv4', re: /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/g },
  { name: 'Potential API secret token', re: /\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z\-_]{30,})\b/g },
  { name: 'Private key header', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

const findings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replaceAll('\\', '/');
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (SKIP_FILES.has(rel)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXTS.has(ext) && entry.name !== '.gitignore') continue;

    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of RULES) {
        rule.re.lastIndex = 0;
        const m = rule.re.exec(line);
        if (m) {
          findings.push({ file: rel, line: idx + 1, rule: rule.name, sample: m[0] });
        }
      }
    });
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error(`\n[OPSEC FAIL] Found ${findings.length} potential leak(s):`);
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line} [${f.rule}] -> ${f.sample}`);
  }
  process.exit(1);
}

console.log('[OPSEC PASS] 0 private IPs, hostnames, user paths, or secrets detected.');
