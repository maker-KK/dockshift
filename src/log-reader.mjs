import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets, sanitizePathForPrivacy } from './classifier.mjs';

const ALLOWED_LOG_EXTS = new Set(['.log', '.out', '.err']);
const FORBIDDEN_NAME_RE = /(token|secret|api[_-]?key|hub_api_key|cred|\.env|password|passwd|id_rsa|private|cookie|profiles\.json|backup[-_]?codes?|recovery|\.(?:pem|pfx|key)$)/i;
const FORBIDDEN_DIR_RE = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.secrets?|credentials|\.config|windows[\\/](system32|syswow64))($|[\\/])/i;

function isSafeLogPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  if (FORBIDDEN_DIR_RE.test(filePath)) return false;
  const base = path.basename(filePath);
  if (!base || FORBIDDEN_NAME_RE.test(base)) return false;
  const ext = path.extname(base).toLowerCase();
  return ALLOWED_LOG_EXTS.has(ext);
}

function isDisallowedBroadRoot(dirPath) {
  const norm = path.resolve(dirPath).replace(/[\\/]+$/, '').toLowerCase();
  // Drive root like C:
  if (/^[a-z]:$/i.test(norm) || norm === '/' || norm === '') return true;
  const home = os.homedir().replace(/[\\/]+$/, '').toLowerCase();
  const broadDirs = new Set([
    home,
    path.join(home, 'desktop').toLowerCase(),
    path.join(home, 'downloads').toLowerCase(),
    path.join(home, 'documents').toLowerCase(),
    path.join(home, 'onedrive').toLowerCase(),
    (process.env.LOCALAPPDATA || '').replace(/[\\/]+$/, '').toLowerCase(),
    (process.env.APPDATA || '').replace(/[\\/]+$/, '').toLowerCase(),
    (process.env.TEMP || '').replace(/[\\/]+$/, '').toLowerCase(),
    (process.env.USERPROFILE || '').replace(/[\\/]+$/, '').toLowerCase(),
  ]);
  return broadDirs.has(norm);
}

function isInsideRoot(targetReal, rootReal) {
  const normTarget = process.platform === 'win32' ? targetReal.toLowerCase() : targetReal;
  const normRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const sep = path.sep;
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normTarget === normRoot || normTarget.startsWith(prefix);
}

export function extractScriptDirsFromItem(item) {
  const dirs = new Set();
  const cmd = String(item?.command || '');
  const matches = cmd.matchAll(/([A-Za-z]:\\[^"'\r\n]+?\.(?:vbs|ps1|cmd|bat|pyw|py|mjs|js|exe))/gi);
  for (const m of matches) {
    const dir = path.dirname(m[1].trim());
    if (dir && !FORBIDDEN_DIR_RE.test(dir) && !isDisallowedBroadRoot(dir)) {
      dirs.add(dir);
    }
  }
  for (const lp of item?.logPaths || []) {
    if (typeof lp === 'string' && lp.trim()) {
      const dir = path.dirname(lp.trim());
      if (dir && !FORBIDDEN_DIR_RE.test(dir) && !isDisallowedBroadRoot(dir)) {
        dirs.add(dir);
      }
    }
  }
  return [...dirs];
}

export function getAllowedRootsForItem(item, extraRoots = []) {
  const roots = new Set(extraRoots.filter(Boolean));
  for (const d of extractScriptDirsFromItem(item)) {
    roots.add(d);
  }
  if (item?.id === 'task:\\DockShift-AutoServer-Daemon' || /dockshift/i.test(item?.rawName || '')) {
    roots.add(path.join(os.homedir(), '.dockshift'));
  }

  const resolved = [];
  for (const r of roots) {
    try {
      if (fs.existsSync(r)) {
        const real = fs.realpathSync(r);
        if (!isDisallowedBroadRoot(real)) resolved.push(real);
      }
    } catch {
      // ignore inaccessible root
    }
  }
  return resolved;
}

/**
 * Discovers up to 5 recent, safe log files strictly contained within the item's own directories.
 */
export function discoverLogFilesForItem(item, { extraRoots = [] } = {}) {
  const allowedRoots = getAllowedRootsForItem(item, extraRoots);
  if (allowedRoots.length === 0) return [];
  const candidates = new Map();

  const tryAdd = (filePath) => {
    if (!filePath || typeof filePath !== 'string') return;
    const trimmed = filePath.trim().replace(/^["']|["']$/g, '');
    if (!isSafeLogPath(trimmed)) return;
    try {
      if (!fs.existsSync(trimmed)) return;
      const real = fs.realpathSync(trimmed);
      if (!isSafeLogPath(real)) return;
      if (!allowedRoots.some((r) => isInsideRoot(real, r))) return;
      const st = fs.statSync(real);
      if (!st.isFile()) return;
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (!candidates.has(key)) {
        candidates.set(key, {
          path: real,
          name: path.basename(real),
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        });
      }
    } catch {
      // skip unreadable
    }
  };

  for (const lp of item?.logPaths || []) {
    tryAdd(lp);
  }

  for (const dir of extractScriptDirsFromItem(item)) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && /\.(log|out|err)$/i.test(entry.name)) {
          tryAdd(path.join(dir, entry.name));
        }
      }
      const logsSub = path.join(dir, 'logs');
      if (fs.existsSync(logsSub) && fs.statSync(logsSub).isDirectory()) {
        for (const entry of fs.readdirSync(logsSub, { withFileTypes: true })) {
          if (entry.isFile() && /\.(log|out|err)$/i.test(entry.name)) {
            tryAdd(path.join(logsSub, entry.name));
          }
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }

  return [...candidates.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 5)
    .map(({ path: p, name, sizeBytes, mtimeMs }) => ({
      path: p,
      name,
      sizeBytes,
      updatedAt: new Date(mtimeMs).toISOString(),
    }));
}

/**
 * Safely reads the tail of a log file with strict extension, forbidden-dir/name,
 * realpath containment (checked before returning 404 to prevent existence oracle),
 * byte-bound, and secret-redaction checks.
 */
export function readSafeLogTail(
  filePath,
  { allowedRoots = [], maxLines = 80, maxBytes = 32768, privacyMask = false, hostname = '', username = '' } = {},
) {
  if (!filePath || typeof filePath !== 'string') {
    throw Object.assign(new Error('Log file path is required'), { status: 400 });
  }
  if (!isSafeLogPath(filePath)) {
    throw Object.assign(new Error('Access denied: file type or sensitive filename is blocked'), { status: 403 });
  }

  const realRoots = [];
  for (const r of allowedRoots) {
    try {
      const rr = fs.realpathSync(r);
      if (!isDisallowedBroadRoot(rr)) realRoots.push(rr);
    } catch {
      // ignore invalid root
    }
  }

  const resolvedLexical = path.resolve(filePath);
  if (realRoots.length === 0 || !realRoots.some((r) => isInsideRoot(resolvedLexical, r))) {
    throw Object.assign(new Error('Access denied: log file is outside allowed directories'), { status: 403 });
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(resolvedLexical);
  } catch {
    throw Object.assign(new Error('Log file not found'), { status: 404 });
  }

  if (!isSafeLogPath(realTarget) || !realRoots.some((r) => isInsideRoot(realTarget, r))) {
    throw Object.assign(new Error('Access denied: resolved target is blocked'), { status: 403 });
  }

  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    throw Object.assign(new Error('Target path is not a regular file'), { status: 400 });
  }

  const readLen = Math.min(stat.size, maxBytes);
  const startOffset = Math.max(0, stat.size - readLen);
  const buf = Buffer.alloc(readLen);
  const fd = fs.openSync(realTarget, 'r');
  try {
    if (readLen > 0) {
      fs.readSync(fd, buf, 0, readLen, startOffset);
    }
  } finally {
    fs.closeSync(fd);
  }

  const text = buf.toString('utf8');
  let rawLines = text.split(/\r?\n/);
  if (startOffset > 0 && rawLines.length > 1) {
    rawLines.shift();
  }
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const parsedMax = Number.parseInt(String(maxLines), 10);
  const limit = Number.isFinite(parsedMax) ? Math.max(1, Math.min(500, parsedMax)) : 80;
  const bounded = rawLines.slice(-limit);
  const safeLines = bounded.map((ln) =>
    privacyMask ? sanitizePathForPrivacy(ln, { hostname, username }) : redactSecrets(ln),
  );

  return {
    file: privacyMask ? path.basename(realTarget) : realTarget,
    fileName: path.basename(realTarget),
    sizeBytes: stat.size,
    truncated: startOffset > 0 || rawLines.length > bounded.length,
    lines: safeLines,
  };
}
