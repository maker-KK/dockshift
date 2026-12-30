import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateAlerts } from './alerts.mjs';
import { AutoDockWatcher, probeDockSensorsWindows } from './autodock.mjs';
import { CATEGORIES, redactSecrets, sanitizePathForPrivacy } from './classifier.mjs';
import { createDemoState, getDemoLogs } from './demo-data.mjs';
import { discoverLogFilesForItem, getAllowedRootsForItem, readSafeLogTail } from './log-reader.mjs';
import { auditNetworkExposure, probeTailscaleServe } from './network-audit.mjs';
import { ProfileStore } from './profiles.mjs';
import {
  applySecurityHeaders,
  createSessionToken,
  isAllowedHost,
  isAllowedOrigin,
  parseJsonBody,
  verifySessionToken,
} from './security.mjs';
import { TelemetryCollector } from './telemetry.mjs';
import { DesktopNotifier, ServiceWatchdog } from './watchdog.mjs';
import { buildAdminCommand, ControlEngine } from './windows-control.mjs';
import { probeWindowsHost } from './windows-probe.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const MAX_SSE_CLIENTS = 10;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function writeSseEvent(res, event, data) {
  if (!res || res.destroyed || res.writableEnded) return false;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function getPrivacyContext() {
  let username = '';
  try {
    username = os.userInfo().username || '';
  } catch {
    // ignore
  }
  return { hostname: os.hostname() || '', username };
}

function scrubText(text, privCtx) {
  if (typeof text !== 'string') return text;
  return sanitizePathForPrivacy(redactSecrets(text), privCtx);
}

export function createDockShiftServer({
  port = 4747,
  demo = false,
  profileStorePath = undefined,
  auditLogPath = undefined,
  persistProfiles = true,
  persistAudit = true,
  probeFn = null,
  serveProbeFn = null,
  sensorFn = probeDockSensorsWindows,
  notifySendFn = null,
  autoDockIntervalMs = 15000,
  telemetryIntervalMs = 3000,
} = {}) {
  const isDemo = Boolean(demo || process.platform !== 'win32');
  const sessionToken = createSessionToken();
  const profileStore = new ProfileStore(profileStorePath, { persist: persistProfiles && !isDemo });
  const control = new ControlEngine({
    demo: isDemo,
    auditPath: auditLogPath,
    persistAudit: persistAudit && !isDemo,
  });
  const notifier = new DesktopNotifier({ demo: isDemo, sendFn: notifySendFn });
  const watchdog = new ServiceWatchdog({ profileStore, control, notifier });
  let actualPort = port;
  let cachedState = isDemo ? createDemoState() : null;
  let cachedNetwork = isDemo
    ? auditNetworkExposure({
        serveEntries: cachedState.demoServeEntries || [],
        items: cachedState.items,
        listeners: cachedState.listeners || [],
      })
    : auditNetworkExposure();
  let cachedAlerts = { alerts: [], counts: { total: 0, active: 0, critical: 0, warning: 0, info: 0 } };
  let lastProbeAt = 0;
  let activeProbe = null;
  const PROBE_TTL_MS = 25000;

  // SSE client pool
  const sseClients = new Set();
  let keepaliveTimer = null;
  let actionQueue = Promise.resolve();

  function runSerialized(fn) {
    const next = actionQueue.then(fn, fn);
    actionQueue = next.catch(() => {});
    return next;
  }

  const telemetry = new TelemetryCollector({
    demo: isDemo,
    intervalMs: telemetryIntervalMs,
    shouldPollGpuFn: () => sseClients.size > 0,
  });

  function broadcastSse(event, payload) {
    for (const res of sseClients) {
      if (!writeSseEvent(res, event, payload)) {
        sseClients.delete(res);
      }
    }
  }

  function recomputeAlerts(state = cachedState) {
    if (!state) return cachedAlerts;
    const telSnap = telemetry.getSnapshot();
    cachedAlerts = evaluateAlerts({
      system: state.system,
      items: state.items,
      network: cachedNetwork,
      telemetryHistory: telSnap.recent,
      dismissedIds: profileStore.getDismissedAlertIds(),
      thresholds: profileStore.getAlertThresholds(),
    });
    return cachedAlerts;
  }

  function applyTelemetryOverlay(state, { preferProbeGpu = false } = {}) {
    if (!state?.system) return state;
    const latest = telemetry.getLatest();
    if (latest) {
      state.system.cpuLoadPct = latest.cpuPct ?? state.system.cpuLoadPct;
      if (!preferProbeGpu) {
        if (typeof latest.gpuUtilPct === 'number') state.system.gpuUtilPct = latest.gpuUtilPct;
        if (typeof latest.gpuTempC === 'number') state.system.gpuTempC = latest.gpuTempC;
        if (typeof latest.gpuPowerW === 'number') state.system.gpuPowerW = latest.gpuPowerW;
        if (typeof latest.vramUsedMb === 'number') state.system.vramUsedMb = latest.vramUsedMb;
        if (latest.npu) state.system.npu = latest.npu;
      } else {
        if (state.system.gpuUtilPct == null && typeof latest.gpuUtilPct === 'number') state.system.gpuUtilPct = latest.gpuUtilPct;
        if (state.system.gpuTempC == null && typeof latest.gpuTempC === 'number') state.system.gpuTempC = latest.gpuTempC;
        if (state.system.gpuPowerW == null && typeof latest.gpuPowerW === 'number') state.system.gpuPowerW = latest.gpuPowerW;
        if (!state.system.vramUsedMb && typeof latest.vramUsedMb === 'number') state.system.vramUsedMb = latest.vramUsedMb;
        if (!state.system.npu && latest.npu) state.system.npu = latest.npu;
      }
    }
    return state;
  }

  // Push every 3s telemetry sample to SSE clients and refresh dynamic alerts
  telemetry.on('sample', (sample) => {
    if (sseClients.size > 0) {
      broadcastSse('telemetry', sample);
    }
    if (cachedState) {
      applyTelemetryOverlay(cachedState);
      const prevSig = `${cachedAlerts.counts.active}:${cachedAlerts.alerts.map((a) => a.id).join(',')}`;
      recomputeAlerts(cachedState);
      const nextSig = `${cachedAlerts.counts.active}:${cachedAlerts.alerts.map((a) => a.id).join(',')}`;
      if (prevSig !== nextSig && sseClients.size > 0) {
        broadcastSse('alerts', cachedAlerts);
      }
    }
  });

  async function refreshStateNow({ fresh = false } = {}) {
    if (activeProbe) {
      if (!fresh) return activeProbe;
      await activeProbe.catch(() => {});
    }
    const runner = probeFn || (() => probeWindowsHost({ selfPort: actualPort }));
    const serveRunner = serveProbeFn || probeTailscaleServe;

    activeProbe = (async () => {
      const [res, serveEntries] = await Promise.all([
        runner(),
        isDemo ? Promise.resolve(cachedState?.demoServeEntries || []) : serveRunner(),
      ]);
      cachedState = res;
      lastProbeAt = Date.now();
      telemetry.updateFromFullState(res);
      applyTelemetryOverlay(res, { preferProbeGpu: true });
      cachedNetwork = auditNetworkExposure({
        serveEntries,
        items: res.items || [],
        listeners: res.listeners || [],
      });
      recomputeAlerts(res);
      if (sseClients.size > 0) {
        broadcastSse('state', buildCompactPayload(res));
        broadcastSse('alerts', cachedAlerts);
      }
      watchdog.evaluate({ items: res.items || [], alerts: cachedAlerts.alerts }).catch(() => {});
      return res;
    })().finally(() => {
      activeProbe = null;
    });

    return activeProbe;
  }

  /**
   * Stale-While-Revalidate cache:
   * Returns cached snapshot immediately (<15ms) while triggering a background refresh when stale.
   * Only awaits when `force=true` or before the initial snapshot exists.
   */
  async function getLatestState(force = false) {
    if (isDemo) {
      if (!cachedState) cachedState = createDemoState();
      cachedState.capturedAt = new Date().toISOString();
      telemetry.updateFromFullState(cachedState);
      cachedNetwork = auditNetworkExposure({
        serveEntries: cachedState.demoServeEntries || [],
        items: cachedState.items,
        listeners: cachedState.listeners || [],
      });
      recomputeAlerts(cachedState);
      return cachedState;
    }

    const now = Date.now();
    if (!force && cachedState) {
      if (now - lastProbeAt >= PROBE_TTL_MS && !activeProbe) {
        refreshStateNow().catch(() => {});
      }
      return cachedState;
    }
    return refreshStateNow({ fresh: force });
  }

  async function executeModeShift(modeId, { selectedItemIds = null, autoReason = null } = {}) {
    return runSerialized(async () => {
      const state = await getLatestState(Boolean(autoReason));
      const plan = profileStore.computeModePlan(modeId, state.items);
      const allowedIds = Array.isArray(selectedItemIds) ? new Set(selectedItemIds) : null;

      const results = [];
      for (const step of plan.actions) {
        if (allowedIds && !allowedIds.has(step.itemId)) continue;
        if (autoReason && step.requiresAdmin) continue;
        const item = state.items.find((it) => it.id === step.itemId);
        if (!item) continue;
        if (step.desiredActive) watchdog.markUserResumed(item.id);
        else watchdog.markUserPaused(item.id);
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
      const refreshed = isDemo ? await getLatestState(false) : await refreshStateNow({ fresh: true });
      return {
        modeId,
        appliedCount: results.filter((r) => r.ok).length,
        skippedOrBlockedCount: results.filter((r) => !r.ok).length,
        results,
        state: refreshed,
      };
    });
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

  function buildCompactPayload(state) {
    const safeItems = (state.items || []).map((it) => ({
      ...it,
      command: it.command ? redactSecrets(it.command) : it.command,
      healthDetail: it.healthDetail ? redactSecrets(it.healthDetail) : it.healthDetail,
      adminCommand: it.requiresAdmin && !it.protected ? buildAdminCommand(it, 'disable') : '',
    }));
    return {
      mode: state.mode,
      capturedAt: state.capturedAt,
      system: state.system,
      items: safeItems,
      categories: CATEGORIES,
      profiles: profileStore.getAll(),
      autoDock: autoDock.getStatus(),
      network: cachedNetwork,
      alerts: cachedAlerts,
      telemetry: telemetry.getSnapshot(),
      watchdog: {
        config: profileStore.getWatchdogConfig(),
        events: watchdog.getEvents(),
      },
      auditLog: control.getAuditLog(),
      security: {
        loopbackOnly: true,
        hostHeaderGuard: true,
        originGuard: true,
        csrfTokenActive: true,
      },
    };
  }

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

      // Enforce Origin & Sec-Fetch-Site on ALL /api/* routes (and CSRF token on mutations)
      if (pathname.startsWith('/api/') && !isAllowedOrigin(req, actualPort)) {
        sendJson(res, 403, { error: 'Cross-site request blocked (Origin / Sec-Fetch-Site mismatch)' });
        return;
      }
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

      // === API Routes ===
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { status: 'ok', service: 'dockshift', version: '2.0.0', demo: isDemo });
        return;
      }

      if (pathname === '/api/stream' && method === 'GET') {
        if (!isAllowedOrigin(req, actualPort)) {
          sendJson(res, 403, { error: 'Cross-site stream blocked' });
          return;
        }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          sendJson(res, 429, { error: 'Too many active SSE streams' });
          return;
        }
        applySecurityHeaders(res);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();
        sseClients.add(res);

        // Immediately emit current telemetry & alerts
        const latestTel = telemetry.getLatest();
        if (latestTel) writeSseEvent(res, 'telemetry', latestTel);
        writeSseEvent(res, 'alerts', cachedAlerts);

        req.on('close', () => {
          sseClients.delete(res);
        });
        res.on('error', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (pathname === '/api/state' && method === 'GET') {
        const state = await getLatestState(false);
        sendJson(res, 200, buildCompactPayload(state));
        return;
      }

      if (pathname === '/api/telemetry' && method === 'GET') {
        sendJson(res, 200, telemetry.getSnapshot());
        return;
      }

      if (pathname === '/api/alerts' && method === 'GET') {
        if (cachedState) recomputeAlerts(cachedState);
        sendJson(res, 200, cachedAlerts);
        return;
      }

      if (pathname === '/api/alerts/dismiss' && method === 'POST') {
        const body = await parseJsonBody(req);
        if (body.clear) {
          profileStore.clearDismissedAlerts();
        } else {
          profileStore.dismissAlert(body.alertId);
        }
        if (cachedState) recomputeAlerts(cachedState);
        if (sseClients.size > 0) broadcastSse('alerts', cachedAlerts);
        sendJson(res, 200, cachedAlerts);
        return;
      }

      if (pathname === '/api/network' && method === 'GET') {
        await getLatestState(false);
        sendJson(res, 200, cachedNetwork);
        return;
      }

      if (pathname === '/api/logs' && method === 'GET') {
        const itemId = url.searchParams.get('itemId') || '';
        const reqFile = url.searchParams.get('file') || '';
        const reqIndexParam = url.searchParams.get('fileIndex');
        const parsedLines = Number.parseInt(url.searchParams.get('lines') || '80', 10);
        const maxLines = Math.min(300, Math.max(10, Number.isFinite(parsedLines) ? parsedLines : 80));
        const mask = url.searchParams.get('mask') === '1';

        const state = await getLatestState(false);
        const item = state.items.find((it) => it.id === itemId);
        if (!item) {
          sendJson(res, 404, { error: 'Service item not found' });
          return;
        }
        if (isDemo) {
          sendJson(res, 200, getDemoLogs(item));
          return;
        }

        const privCtx = getPrivacyContext();
        const files = discoverLogFilesForItem(item);
        const allowedRoots = getAllowedRootsForItem(item);
        if (files.length === 0) {
          sendJson(res, 200, { files: [], activeIndex: -1, activeFile: null, truncated: false, lines: [] });
          return;
        }

        let targetIdx = 0;
        if (reqIndexParam !== null && reqIndexParam !== '') {
          const parsedIdx = Number.parseInt(reqIndexParam, 10);
          if (!Number.isInteger(parsedIdx) || parsedIdx < 0 || parsedIdx >= files.length) {
            sendJson(res, 403, { error: 'Requested log file is not permitted for this service' });
            return;
          }
          targetIdx = parsedIdx;
        } else if (reqFile) {
          const matchedIdx = files.findIndex((f) =>
            process.platform === 'win32' ? f.path.toLowerCase() === reqFile.toLowerCase() : f.path === reqFile,
          );
          if (matchedIdx < 0) {
            sendJson(res, 403, { error: 'Requested log file is not permitted for this service' });
            return;
          }
          targetIdx = matchedIdx;
        }

        const targetFile = files[targetIdx].path;
        const tail = readSafeLogTail(targetFile, { allowedRoots, maxLines, privacyMask: mask });
        sendJson(res, 200, {
          files: files.map((f, idx) => ({
            index: idx,
            name: mask ? scrubText(f.name, privCtx) : f.name,
            sizeBytes: f.sizeBytes,
            mtimeMs: f.mtimeMs,
          })),
          activeIndex: targetIdx,
          activeFile: mask ? scrubText(tail.fileName, privCtx) : tail.fileName,
          sizeBytes: tail.sizeBytes,
          truncated: tail.truncated,
          lines: tail.lines,
        });
        return;
      }

      if (pathname === '/api/watchdog' && method === 'GET') {
        sendJson(res, 200, {
          config: profileStore.getWatchdogConfig(),
          events: watchdog.getEvents(),
        });
        return;
      }

      if (pathname === '/api/watchdog' && method === 'POST') {
        const body = await parseJsonBody(req);
        const config = profileStore.updateWatchdogConfig(body);
        sendJson(res, 200, { config, events: watchdog.getEvents() });
        return;
      }

      if (pathname === '/api/notify/test' && method === 'POST') {
        const resNotif = await notifier.notify({
          key: 'test',
          title: 'DockShift 테스트 알림',
          body: '무창 Windows 데스크톱 알림이 정상 작동합니다.',
          force: true,
        });
        sendJson(res, 200, resNotif);
        return;
      }

      if (pathname === '/api/export/diagnostics' && method === 'GET') {
        const state = await getLatestState(false);
        const privCtx = getPrivacyContext();
        const scrubbedAlerts = {
          counts: cachedAlerts.counts,
          alerts: (cachedAlerts.alerts || []).map((a) => ({
            ...a,
            id: scrubText(a.id, privCtx),
            titleKo: scrubText(a.titleKo, privCtx),
            titleEn: scrubText(a.titleEn, privCtx),
            detailKo: scrubText(a.detailKo, privCtx),
            detailEn: scrubText(a.detailEn, privCtx),
            itemId: a.itemId ? scrubText(a.itemId, privCtx) : null,
          })),
        };
        const payload = {
          exportedAt: new Date().toISOString(),
          service: 'dockshift',
          version: '2.0.0',
          system: {
            ...state.system,
            hostname: 'HOST-REDACTED',
          },
          alerts: scrubbedAlerts,
          networkSummary: cachedNetwork.summary,
          serveEntries: cachedNetwork.serveEntries.map((e) => ({
            externalPort: e.externalPort,
            scope: e.scope,
            mountPath: scrubText(e.mountPath || '/', privCtx),
            targetPort: e.targetPort,
            status: e.status,
            matchedItemName: e.matchedItemName ? scrubText(e.matchedItemName, privCtx) : null,
          })),
          items: state.items.map((it) => ({
            id: scrubText(it.id, privCtx),
            displayName: scrubText(it.displayName, privCtx),
            category: it.category,
            sourceType: it.sourceType,
            status: it.status,
            health: it.health,
            healthState: it.healthState,
            healthDetail: it.healthDetail ? scrubText(it.healthDetail, privCtx) : null,
            ramMb: it.ramMb,
            vramMb: it.vramMb,
            ports: it.ports,
            command: scrubText(it.command || '', privCtx),
          })),
          telemetry: telemetry.getSnapshot(),
        };
        sendJson(res, 200, payload, {
          'Content-Disposition': 'attachment; filename="dockshift-diagnostics.json"',
        });
        return;
      }

      if (pathname === '/api/refresh' && method === 'POST') {
        const state = await getLatestState(true);
        sendJson(res, 200, buildCompactPayload(state));
        return;
      }

      if (pathname === '/api/action' && method === 'POST') {
        const body = await parseJsonBody(req);
        const outcome = await runSerialized(async () => {
          const state = await getLatestState(false);
          const item = state.items.find((it) => it.id === body.itemId);
          if (!item) return { notFound: true };
          if (body.action === 'stop' || body.action === 'disable' || body.action === 'shutdown' || body.action === 'sleep') {
            watchdog.markUserPaused(item.id);
          } else if (body.action === 'start' || body.action === 'enable' || body.action === 'wake' || body.action === 'restart') {
            watchdog.markUserResumed(item.id);
          }
          const result = await control.executeAction(item, body.action, state);
          const refreshed = isDemo ? await getLatestState(false) : await refreshStateNow({ fresh: true });
          return { result, refreshed };
        });
        if (outcome.notFound) {
          sendJson(res, 404, { error: 'Service item not found in live inventory' });
          return;
        }
        sendJson(res, outcome.result.ok ? 200 : 409, {
          result: outcome.result,
          state: buildCompactPayload(outcome.refreshed),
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
        if (body.selectedItemIds !== undefined && body.selectedItemIds !== null && !Array.isArray(body.selectedItemIds)) {
          sendJson(res, 400, { error: 'selectedItemIds must be an array' });
          return;
        }
        autoDock.notifyManualModeChange();
        const outcome = await executeModeShift(body.modeId, {
          selectedItemIds: body.selectedItemIds,
        });
        sendJson(res, 200, {
          modeId: outcome.modeId,
          appliedCount: outcome.appliedCount,
          skippedOrBlockedCount: outcome.skippedOrBlockedCount,
          results: outcome.results,
          state: buildCompactPayload(outcome.state),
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

      // === Static Frontend Serving (Path Traversal & Case-Insensitive Hardened) ===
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
        let realResolved;
        let realPublic;
        try {
          realResolved = fs.realpathSync(resolved);
          realPublic = fs.realpathSync(PUBLIC_DIR);
        } catch {
          sendJson(res, 404, { error: 'Not found' });
          return;
        }
        const cmpResolved = process.platform === 'win32' ? realResolved.toLowerCase() : realResolved;
        const cmpPublic = process.platform === 'win32' ? realPublic.toLowerCase() : realPublic;
        if (cmpResolved !== cmpPublic && !cmpResolved.startsWith(cmpPublic + path.sep)) {
          sendJson(res, 403, { error: 'Forbidden path' });
          return;
        }

        const ext = path.extname(realResolved).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const canonicalRel = path.relative(realPublic, realResolved).replaceAll('\\', '/').toLowerCase();
        const isHtml = ext === '.html' || ext === '.htm';

        if (canonicalRel === 'index.html') {
          const html = fs
            .readFileSync(realResolved, 'utf8')
            .replace('__DOCKSHIFT_TOKEN__', sessionToken);
          applySecurityHeaders(res, { isHtml: true });
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': Buffer.byteLength(html),
          });
          res.end(method === 'HEAD' ? undefined : html);
          return;
        }

        const content = fs.readFileSync(realResolved);
        applySecurityHeaders(res, { isHtml });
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
      const message = status >= 500 ? 'Internal server error' : err.message || 'Request failed';
      sendJson(res, status, { error: message });
    }
  });

  return {
    server,
    sessionToken,
    profileStore,
    control,
    autoDock,
    telemetry,
    watchdog,
    notifier,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          actualPort = typeof addr === 'object' && addr ? addr.port : port;
          telemetry.start();
          autoDock.start();
          keepaliveTimer = setInterval(() => {
            for (const res of sseClients) {
              try {
                res.write(': keepalive\n\n');
              } catch {
                sseClients.delete(res);
              }
            }
          }, 20000);
          keepaliveTimer.unref?.();

          if (!isDemo) {
            refreshStateNow().catch(() => {});
          } else {
            telemetry.updateFromFullState(cachedState);
            recomputeAlerts(cachedState);
          }
          resolve({ host: '127.0.0.1', port: actualPort, token: sessionToken, demo: isDemo });
        });
      });
    },
    close() {
      autoDock.stop();
      telemetry.stop();
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
