import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutoDockWatcher, probeDockSensorsWindows } from './autodock.mjs';
import { CATEGORIES } from './classifier.mjs';
import { createDemoState } from './demo-data.mjs';
import { ProfileStore } from './profiles.mjs';
import {
  applySecurityHeaders,
  createSessionToken,
  isAllowedHost,
  isAllowedOrigin,
  parseJsonBody,
  verifySessionToken,
} from './security.mjs';
import { ControlEngine } from './windows-control.mjs';
import { probeWindowsHost } from './windows-probe.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createDockShiftServer({
  port = 4747,
  demo = false,
  profileStorePath = undefined,
  persistProfiles = true,
  probeFn = null,
  sensorFn = probeDockSensorsWindows,
  autoDockIntervalMs = 15000,
} = {}) {
  const isDemo = Boolean(demo || process.platform !== 'win32');
  const sessionToken = createSessionToken();
  const profileStore = new ProfileStore(profileStorePath, { persist: persistProfiles && !isDemo });
  const control = new ControlEngine({ demo: isDemo });

  let cachedState = isDemo ? createDemoState() : null;
  let lastProbeAt = 0;
  let activeProbe = null;
  const PROBE_TTL_MS = 25000;

  async function getLatestState(force = false) {
    if (isDemo) {
      if (!cachedState) cachedState = createDemoState();
      cachedState.capturedAt = new Date().toISOString();
      return cachedState;
    }
    const now = Date.now();
    if (!force && cachedState && now - lastProbeAt < PROBE_TTL_MS) {
      return cachedState;
    }
    if (activeProbe) return activeProbe;
    const runner = probeFn || probeWindowsHost;
    activeProbe = runner()
      .then((res) => {
        cachedState = res;
        lastProbeAt = Date.now();
        return res;
      })
      .finally(() => {
        activeProbe = null;
      });
    return activeProbe;
  }

  async function executeModeShift(modeId, { selectedItemIds = null, autoReason = null } = {}) {
    const state = await getLatestState(Boolean(autoReason));
    const plan = profileStore.computeModePlan(modeId, state.items);
    const allowedIds = Array.isArray(selectedItemIds) ? new Set(selectedItemIds) : null;

    const results = [];
    for (const step of plan.actions) {
      if (allowedIds && !allowedIds.has(step.itemId)) continue;
      if (autoReason && step.requiresAdmin) continue; // Auto-Dock never blocks waiting on UAC prompts
      const item = state.items.find((it) => it.id === step.itemId);
      if (!item) continue;
      const r = await control.executeAction(item, step.actionType, state);
      results.push({ ...step, ...r });
    }

    profileStore.setActiveMode(modeId);
    if (autoReason) {
      control.recordAudit({
        itemId: `autodock:${modeId}`,
        name: `Auto-Dock -> ${modeId}`,
        action: 'auto-mode',
        ok: true,
        message: `${autoReason} (${results.filter((r) => r.ok).length} applied)`,
      });
    }
    const refreshed = isDemo ? state : await getLatestState(true);
    return {
      modeId,
      appliedCount: results.filter((r) => r.ok).length,
      skippedOrBlockedCount: results.filter((r) => !r.ok).length,
      results,
      state: refreshed,
    };
  }

  const autoDock = new AutoDockWatcher({
    profileStore,
    demo: isDemo,
    sensorFn,
    intervalMs: autoDockIntervalMs,
    onTriggerMode: async (targetMode, { reason }) => {
      await executeModeShift(targetMode, { autoReason: reason });
    },
  });

  function buildFullResponse(state) {
    return {
      ...state,
      categories: CATEGORIES,
      profiles: profileStore.getAll(),
      autoDock: autoDock.getStatus(),
      auditLog: control.getAuditLog(),
      security: {
        loopbackOnly: true,
        hostHeaderGuard: true,
        originGuard: true,
        csrfTokenActive: true,
      },
    };
  }

  let actualPort = port;

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host;
      if (!isAllowedHost(hostHeader, actualPort)) {
        sendJson(res, 403, { error: 'Forbidden host header (DNS rebinding protection)' });
        return;
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${actualPort}`);
      const pathname = url.pathname;
      const method = req.method || 'GET';

      // Enforce Origin & CSRF token on ALL state-changing requests
      if (method !== 'GET' && method !== 'HEAD') {
        if (!isAllowedOrigin(req, actualPort)) {
          sendJson(res, 403, { error: 'Cross-site request blocked (Origin / Sec-Fetch-Site mismatch)' });
          return;
        }
        const providedToken = req.headers['x-dockshift-token'];
        if (!verifySessionToken(providedToken, sessionToken)) {
          sendJson(res, 401, { error: 'Missing or invalid session token' });
          return;
        }
      }

      // API Routes
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { status: 'ok', service: 'dockshift', demo: isDemo });
        return;
      }

      if (pathname === '/api/state' && method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const state = await getLatestState(force);
        sendJson(res, 200, buildFullResponse(state));
        return;
      }

      if (pathname === '/api/refresh' && method === 'POST') {
        const state = await getLatestState(true);
        sendJson(res, 200, buildFullResponse(state));
        return;
      }

      if (pathname === '/api/action' && method === 'POST') {
        const body = await parseJsonBody(req);
        const state = await getLatestState(false);
        const item = state.items.find((it) => it.id === body.itemId);
        if (!item) {
          sendJson(res, 404, { error: 'Service item not found in live inventory' });
          return;
        }
        const result = await control.executeAction(item, body.action, state);
        const refreshed = isDemo ? state : await getLatestState(true);
        sendJson(res, result.ok ? 200 : 409, {
          result,
          state: buildFullResponse(refreshed),
        });
        return;
      }

      if (pathname === '/api/mode/plan' && method === 'POST') {
        const body = await parseJsonBody(req);
        const state = await getLatestState(false);
        const plan = profileStore.computeModePlan(body.modeId, state.items);
        sendJson(res, 200, { plan });
        return;
      }

      if (pathname === '/api/mode/apply' && method === 'POST') {
        const body = await parseJsonBody(req);
        const outcome = await executeModeShift(body.modeId, {
          selectedItemIds: body.selectedItemIds,
        });
        autoDock.notifyManualModeChange();
        sendJson(res, 200, {
          modeId: outcome.modeId,
          appliedCount: outcome.appliedCount,
          skippedOrBlockedCount: outcome.skippedOrBlockedCount,
          results: outcome.results,
          state: buildFullResponse(outcome.state),
        });
        return;
      }

      if (pathname === '/api/autodock' && method === 'GET') {
        sendJson(res, 200, { autoDock: autoDock.getStatus() });
        return;
      }

      if (pathname === '/api/autodock' && method === 'POST') {
        const body = await parseJsonBody(req);
        profileStore.updateAutoDockConfig(body);
        const status = await autoDock.tick();
        sendJson(res, 200, { autoDock: status, profiles: profileStore.getAll() });
        return;
      }

      if (pathname === '/api/profiles/override' && method === 'POST') {
        const body = await parseJsonBody(req);
        const profiles = profileStore.setItemOverride(body.modeId, body.itemId, body.enabled);
        sendJson(res, 200, { profiles });
        return;
      }

      if (pathname === '/api/profiles/custom' && method === 'POST') {
        const body = await parseJsonBody(req);
        const mode = profileStore.saveCustomMode(body);
        sendJson(res, 200, { mode, profiles: profileStore.getAll() });
        return;
      }

      if (pathname === '/api/profiles/custom' && method === 'DELETE') {
        const body = await parseJsonBody(req);
        const profiles = profileStore.deleteCustomMode(body.modeId);
        sendJson(res, 200, { profiles });
        return;
      }

      // Static frontend serving (path traversal hardened)
      if (method === 'GET' || method === 'HEAD') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, relPath);
        if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
          sendJson(res, 403, { error: 'Forbidden path' });
          return;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          sendJson(res, 404, { error: 'Not found' });
          return;
        }

        const ext = path.extname(resolved).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';

        if (relPath === 'index.html') {
          // Inject per-session CSRF token via safe meta tag (never stored in cookies accessible cross-site)
          const html = fs
            .readFileSync(resolved, 'utf8')
            .replace('__DOCKSHIFT_TOKEN__', sessionToken);
          applySecurityHeaders(res, { isHtml: true });
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': Buffer.byteLength(html),
          });
          res.end(method === 'HEAD' ? undefined : html);
          return;
        }

        const content = fs.readFileSync(resolved);
        applySecurityHeaders(res);
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': content.length,
        });
        res.end(method === 'HEAD' ? undefined : content);
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      const status = Number.isInteger(err.status) ? err.status : 500;
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  return {
    server,
    sessionToken,
    profileStore,
    control,
    autoDock,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          actualPort = typeof addr === 'object' && addr ? addr.port : port;
          autoDock.start();
          if (!isDemo) {
            // Warm cache asynchronously so first browser load is fast
            getLatestState(true).catch(() => {});
          }
          resolve({ host: '127.0.0.1', port: actualPort, token: sessionToken, demo: isDemo });
        });
      });
    },
    close() {
      autoDock.stop();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
