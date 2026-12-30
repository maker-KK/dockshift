// DockShift v2.0 — Real-Time Hybrid Laptop & Home-Server Control & Observability Deck
// Lucian UX/UI Prompt #039, #433, #435, #472 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/

import { createTranslator, formatMb } from './i18n.js';
import { createModeSwitcher } from './mode-switcher.js';
import { createResourceBar } from './resource-bar.js';
import { renderSparklineCard } from './sparklines.js';
import { createToastManager } from './toast.js';

const CSRF_TOKEN = document.querySelector('meta[name="dockshift-token"]')?.content || '';

const CATEGORY_ICONS = {
  'ai-llm':
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v3m0 12v3M3 12h3m12 0h3M6.3 6.3l2.1 2.1m7.2 7.2 2.1 2.1M17.7 6.3l-2.1 2.1M8.4 15.6l-2.1 2.1"></path><circle cx="12" cy="12" r="4"></circle></svg>',
  virtualization:
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 7.5 12 12l9-4.5L12 3z"></path><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5"></path></svg>',
  'dev-bridge':
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9 5 12l3 3M16 9l3 3-3 3M13.5 7l-3 10"></path></svg>',
  'desktop-tray':
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2.5"></rect><path d="M3 13h18M9 21h6"></path></svg>',
  'security-system':
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.8-3 8.5-7 10-4-1.5-7-5.2-7-10V6l7-3z"></path></svg>',
};

const VALID_VIEWS = ['overview', 'services', 'ai-gpu', 'network'];

const appState = {
  data: null,
  lang: localStorage.getItem('dockshift-lang') || 'ko',
  theme:
    localStorage.getItem('dockshift-theme') ||
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  privacyMask: false,
  activeView: VALID_VIEWS.includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'overview',
  showDismissedAlerts: false,
  portScopeFilter: 'all',
  selectedModeId: 'home-server',
  modePlan: null,
  uncheckedPlanIds: new Set(),
  categoryFilter: 'all',
  statusFilter: 'all',
  sortBy: 'memory',
  searchQuery: '',
  pendingItemIds: new Set(),
  applyingMode: false,
  inspectedItemId: null,
  inspectedLogFileIndex: null,
  sseConnected: false,
};

const t = createTranslator(() => appState.lang);

// DOM references
const el = {
  hostName: document.getElementById('host-name'),
  liveBadge: document.getElementById('live-badge'),
  sseBadge: document.getElementById('sse-badge'),
  modeTabs: document.getElementById('mode-tabs'),
  modePill: document.getElementById('mode-pill'),
  btnNewMode: document.getElementById('btn-new-mode'),
  btnPrivacy: document.getElementById('btn-privacy'),
  btnAudit: document.getElementById('btn-audit'),
  btnLang: document.getElementById('btn-lang'),
  btnTheme: document.getElementById('btn-theme'),
  themeIco: document.getElementById('theme-ico'),
  btnRefresh: document.getElementById('btn-refresh'),
  viewTablist: document.getElementById('view-tablist'),
  navAlertCount: document.getElementById('nav-alert-count'),
  navSvcCount: document.getElementById('nav-svc-count'),
  navAiCount: document.getElementById('nav-ai-count'),
  navNetBadge: document.getElementById('nav-net-badge'),
  batteryBanner: document.getElementById('battery-banner'),
  batteryDesc: document.getElementById('battery-suggest-desc'),
  btnQuickBattery: document.getElementById('btn-quick-battery'),
  alertCenter: document.getElementById('alert-center'),
  alertSummaryChips: document.getElementById('alert-summary-chips'),
  alertList: document.getElementById('alert-list'),
  btnRestoreAlerts: document.getElementById('btn-restore-alerts'),
  sparkCpu: document.getElementById('spark-cpu'),
  sparkRam: document.getElementById('spark-ram'),
  sparkGpu: document.getElementById('spark-gpu'),
  sparkDisk: document.getElementById('spark-disk'),
  adPhaseBadge: document.getElementById('ad-phase-badge'),
  adAcPill: document.getElementById('ad-ac-pill'),
  adHdmiPill: document.getElementById('ad-hdmi-pill'),
  adIdleText: document.getElementById('ad-idle-text'),
  btnBindHdmi: document.getElementById('btn-bind-hdmi'),
  adDelay: document.getElementById('ad-delay'),
  adEnabled: document.getElementById('ad-enabled'),
  adSwWrap: document.getElementById('ad-sw-wrap'),
  sysSubtitle: document.getElementById('sys-subtitle'),
  powerPill: document.getElementById('power-pill'),
  powerLabel: document.getElementById('power-label'),
  ramMeter: document.getElementById('ram-meter'),
  mRam: document.getElementById('m-ram'),
  mCommit: document.getElementById('m-commit'),
  mVram: document.getElementById('m-vram'),
  mGpuMeta: document.getElementById('m-gpu-meta'),
  mActive: document.getElementById('m-active'),
  mIssues: document.getElementById('m-issues'),
  mDisk: document.getElementById('m-disk'),
  mUptime: document.getElementById('m-uptime'),
  shiftTitle: document.getElementById('shift-title'),
  shiftDesc: document.getElementById('shift-desc'),
  shiftBadge: document.getElementById('shift-badge'),
  shiftSummary: document.getElementById('shift-summary'),
  shiftDiffList: document.getElementById('shift-diff-list'),
  shiftFootnote: document.getElementById('shift-footnote'),
  btnDeleteMode: document.getElementById('btn-delete-mode'),
  btnApplyMode: document.getElementById('btn-apply-mode'),
  catChips: document.getElementById('cat-chips'),
  searchInput: document.getElementById('search-input'),
  statusFilter: document.getElementById('status-filter'),
  sortSelect: document.getElementById('sort-select'),
  deckCount: document.getElementById('deck-count'),
  serviceList: document.getElementById('service-list'),
  accelBanner: document.getElementById('accelerator-banner'),
  aiEnginesSub: document.getElementById('ai-engines-sub'),
  aiCardsGrid: document.getElementById('ai-cards-grid'),
  wslSection: document.getElementById('wsl-section'),
  watchdogControls: document.getElementById('watchdog-controls'),
  watchdogEvents: document.getElementById('watchdog-events'),
  btnTestNotify: document.getElementById('btn-test-notify'),
  serveSummary: document.getElementById('serve-summary'),
  serveList: document.getElementById('serve-list'),
  portAuditSummary: document.getElementById('port-audit-summary'),
  portScopeFilter: document.getElementById('port-scope-filter'),
  portAuditBody: document.getElementById('port-audit-body'),
  lastUpdated: document.getElementById('last-updated'),
  inspectorDialog: document.getElementById('inspector-dialog'),
  inspTitle: document.getElementById('insp-title'),
  inspSub: document.getElementById('insp-sub'),
  inspBody: document.getElementById('insp-body'),
  inspFooter: document.getElementById('insp-footer'),
  customModeDialog: document.getElementById('custom-mode-dialog'),
  customModeForm: document.getElementById('custom-mode-form'),
  cmName: document.getElementById('cm-name'),
  cmDesc: document.getElementById('cm-desc'),
  cmSnapshot: document.getElementById('cm-snapshot'),
  auditDialog: document.getElementById('audit-dialog'),
  auditBody: document.getElementById('audit-body'),
  toastRegion: document.getElementById('toast-region'),
};

const toast = createToastManager(el.toastRegion, { getUndoLabel: () => t('undo') });
const resourceBar = createResourceBar(el.ramMeter, {
  onSelectCategory: (cat) => {
    appState.categoryFilter = appState.categoryFilter === cat ? 'all' : cat;
    setActiveView('services');
    renderCategoryChips();
    renderServiceDeck();
  },
});
const modeSwitcher = createModeSwitcher(el.modeTabs, el.modePill, {
  onSelect: async (modeId) => {
    appState.selectedModeId = modeId;
    appState.uncheckedPlanIds.clear();
    await fetchModePlan(modeId);
    renderModeSection();
  },
});

// === Helpers ===

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function maskText(text) {
  if (!appState.privacyMask || typeof text !== 'string') return text;
  return text
    .replace(/([A-Za-z]:\\Users\\)([^\\/\s"']+)/g, '$1<user>')
    .replace(/(\/Users\/|\/home\/)([^/\s"']+)/g, '$1<user>')
    .replace(/\b100\.(?:[6-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, '100.x.x.x')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '192.168.x.x')
    .replace(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '10.x.x.x')
    .replace(/\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g, '172.x.x.x')
    .replace(/\b(?:fd[0-9a-f]{2}|fc00|fe80):[0-9a-f:]{2,}\b/gi, '<private-ipv6>')
    .replace(/\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/gi, '<private-mesh>');
}

async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-DockShift-Token'] = CSRF_TOKEN;
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const res = await fetch(url, { ...options, method, headers });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) {
    throw new Error(payload.error || `HTTP ${res.status}`);
  }
  return { status: res.status, data: payload };
}

function applyTheme(nextTheme, { suppressTransitions = false } = {}) {
  appState.theme = nextTheme;
  localStorage.setItem('dockshift-theme', nextTheme);
  if (suppressTransitions) {
    document.documentElement.classList.add('is-theme-switching');
  }
  document.documentElement.setAttribute('data-theme', nextTheme);
  if (suppressTransitions) {
    void document.documentElement.offsetWidth;
    requestAnimationFrame(() => {
      document.documentElement.classList.remove('is-theme-switching');
    });
  }
  el.themeIco.innerHTML =
    nextTheme === 'dark'
      ? '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4l1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4l1.4-1.4"></path>'
      : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"></path>';
}

function applyStaticI18n() {
  document.documentElement.lang = appState.lang;
  el.btnLang.textContent = appState.lang === 'ko' ? 'EN' : '한글';
  el.searchInput.placeholder = t('searchPlaceholder');
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key) node.textContent = t(key);
  });
  const privacySpan = el.btnPrivacy.querySelector('span');
  if (privacySpan) privacySpan.textContent = appState.privacyMask ? t('privacyOn') : t('privacy');
}

function setActiveView(viewId, { focusTab = false, updateHash = true } = {}) {
  if (!VALID_VIEWS.includes(viewId)) return;
  appState.activeView = viewId;
  if (updateHash && window.location.hash !== `#${viewId}`) {
    history.replaceState(null, '', `#${viewId}`);
  }
  el.viewTablist.querySelectorAll('.view-tab').forEach((tab) => {
    const selected = tab.dataset.view === viewId;
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    tab.setAttribute('tabindex', selected ? '0' : '-1');
    if (selected) {
      if (focusTab) tab.focus();
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
  for (const v of VALID_VIEWS) {
    const panel = document.getElementById(`panel-${v}`);
    if (!panel) continue;
    if (v === viewId) {
      panel.removeAttribute('hidden');
      panel.setAttribute('tabindex', '0');
    } else {
      panel.setAttribute('hidden', 'until-found');
      panel.removeAttribute('tabindex');
    }
  }
  if (viewId === 'overview') {
    requestAnimationFrame(() => modeSwitcher.recalibrate());
  }
}

function wireDialogLightDismiss(dialogEl) {
  dialogEl.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => dialogEl.close());
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialogEl.addEventListener('click', (event) => {
      if (event.target !== dialogEl) return;
      const rect = dialogEl.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) dialogEl.close();
    });
  }
}

// === Data Loading & SSE ===

async function fetchState(force = false) {
  const { data } = force
    ? await apiFetch('/api/refresh', { method: 'POST', body: '{}' })
    : await apiFetch('/api/state');
  appState.data = data;
  if (!appState._bootModeAdopted) {
    appState._bootModeAdopted = true;
    appState.selectedModeId = data.profiles.activeMode || 'home-server';
  } else if (!appState.selectedModeId || !data.profiles.modes.some((m) => m.id === appState.selectedModeId)) {
    appState.selectedModeId = data.profiles.activeMode || 'home-server';
  }
  await fetchModePlan(appState.selectedModeId);
  renderAll();
}

async function fetchModePlan(modeId) {
  const { data } = await apiFetch('/api/mode/plan', {
    method: 'POST',
    body: JSON.stringify({ modeId }),
  });
  appState.modePlan = data.plan;
}

let sseSource = null;
let sseRetryMs = 1500;
let sseRetryTimer = null;

function updateSseBadge() {
  el.sseBadge.textContent = appState.sseConnected ? t('sseConnected') : t('sseFallback');
  el.sseBadge.className = `badge ${appState.sseConnected ? 'badge-running' : 'badge-stopped'}`;
}

function connectSse() {
  if (typeof EventSource === 'undefined') return;
  if (sseRetryTimer) {
    clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
  }
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  sseSource = new EventSource('/api/stream');

  sseSource.onopen = () => {
    appState.sseConnected = true;
    sseRetryMs = 1500;
    updateSseBadge();
  };

  sseSource.addEventListener('telemetry', (ev) => {
    try {
      const sample = JSON.parse(ev.data);
      if (!appState.data) return;
      if (!appState.data.telemetry) appState.data.telemetry = { current: sample, recent: [], hourly: [] };
      const recent = appState.data.telemetry.recent;
      const last = recent[recent.length - 1];
      if (!last || last.ts !== sample.ts) {
        recent.push(sample);
        if (recent.length > 120) recent.shift();
      }
      appState.data.telemetry.current = sample;
      // Patch live KPI numbers smoothly
      appState.data.system.cpuLoadPct = sample.cpuPct ?? appState.data.system.cpuLoadPct;
      if (typeof sample.ramUsedGb === 'number') appState.data.system.ramUsedGb = sample.ramUsedGb;
      if (typeof sample.gpuUtilPct === 'number') appState.data.system.gpuUtilPct = sample.gpuUtilPct;
      if (typeof sample.vramUsedMb === 'number') appState.data.system.vramUsedMb = sample.vramUsedMb;
      if (typeof sample.gpuTempC === 'number') appState.data.system.gpuTempC = sample.gpuTempC;
      if (typeof sample.gpuPowerW === 'number') appState.data.system.gpuPowerW = sample.gpuPowerW;
      if (sample.npu) appState.data.system.npu = sample.npu;

      if (appState.activeView === 'overview') {
        renderSparklines();
        renderTelemetryMetricsOnly();
      } else if (appState.activeView === 'ai-gpu') {
        renderAcceleratorBanner();
      }
    } catch {
      // ignore malformed event
    }
  });

  sseSource.addEventListener('alerts', (ev) => {
    try {
      const alertsData = JSON.parse(ev.data);
      if (!appState.data) return;
      appState.data.alerts = alertsData;
      renderNavBadges();
      renderAlertCenter();
    } catch {
      // ignore
    }
  });

  sseSource.addEventListener('state', async (ev) => {
    try {
      const next = JSON.parse(ev.data);
      if (appState.applyingMode || appState.pendingItemIds.size > 0) return;
      appState.data = next;
      const activeTag = document.activeElement?.tagName;
      const editingInput = activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA';
      const modalOpen = el.inspectorDialog.open || el.customModeDialog.open || el.auditDialog.open;
      if (modalOpen || editingInput) {
        renderTopbar();
        renderNavBadges();
        renderAlertCenter();
        renderSparklines();
        renderTelemetryMetricsOnly();
        return;
      }
      try {
        await fetchModePlan(appState.selectedModeId);
      } catch {
        // ignore transient plan refresh failure
      }
      renderAll({ skipInspector: true });
    } catch {
      // ignore
    }
  });

  sseSource.onerror = () => {
    appState.sseConnected = false;
    updateSseBadge();
    if (sseSource) {
      sseSource.close();
      sseSource = null;
    }
    const wait = sseRetryMs;
    sseRetryMs = Math.min(sseRetryMs * 2, 20000);
    if (sseRetryTimer) clearTimeout(sseRetryTimer);
    sseRetryTimer = setTimeout(() => {
      sseRetryTimer = null;
      if (document.visibilityState === 'visible') connectSse();
    }, wait);
  };
}

// === Rendering ===

function renderAll({ skipInspector = false } = {}) {
  if (!appState.data) return;
  applyStaticI18n();
  renderTopbar();
  renderNavBadges();
  renderBatteryBanner();
  renderAlertCenter();
  renderSparklines();
  renderAutoDockBar();
  renderTelemetry();
  renderModeSection();
  renderCategoryChips();
  renderServiceDeck();
  renderAiGpuView();
  renderNetworkWatchdogView();
  if (!skipInspector && el.inspectorDialog.open && appState.inspectedItemId) {
    renderInspectorContent(appState.inspectedItemId);
  }
  if (el.auditDialog.open) {
    renderAuditDialog();
  }
}

function renderTopbar() {
  const { system, mode, capturedAt } = appState.data;
  const host = appState.privacyMask ? 'HYBRID-LAPTOP-01' : system.hostname || 'LOCAL-HOST';
  el.hostName.textContent = host;
  el.liveBadge.textContent = mode === 'demo' ? t('demoBadge') : t('liveBadge');
  el.liveBadge.className = `badge ${mode === 'demo' ? 'badge-warning' : 'badge-running'}`;
  updateSseBadge();

  const timeStr = capturedAt
    ? new Date(capturedAt).toLocaleTimeString(appState.lang === 'ko' ? 'ko-KR' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '--';
  el.lastUpdated.textContent = t('updatedAt', { time: timeStr });
}

function renderNavBadges() {
  const items = appState.data?.items || [];
  const activeAlerts = appState.data?.alerts?.counts?.active || 0;
  const aiCount = items.filter((i) => i.category === 'ai-llm').length;
  const danglingCount = appState.data?.network?.summary?.danglingServe || 0;

  el.navAlertCount.hidden = activeAlerts === 0;
  el.navAlertCount.textContent = String(activeAlerts);
  el.navSvcCount.textContent = String(items.length);
  el.navAiCount.textContent = String(aiCount);
  el.navNetBadge.hidden = danglingCount === 0;
  el.navNetBadge.textContent = String(danglingCount);
}

function renderAlertCenter() {
  const alertsObj = appState.data?.alerts;
  if (!alertsObj || !alertsObj.alerts) {
    el.alertCenter.hidden = true;
    return;
  }
  const all = alertsObj.alerts;
  const dismissedCount = all.filter((a) => a.dismissed).length;
  const visible = appState.showDismissedAlerts ? all : all.filter((a) => !a.dismissed);

  if (visible.length === 0 && dismissedCount === 0) {
    el.alertCenter.hidden = true;
    return;
  }

  el.alertCenter.hidden = false;
  el.btnRestoreAlerts.hidden = dismissedCount === 0;
  el.btnRestoreAlerts.textContent = appState.showDismissedAlerts
    ? `${t('dismissAlert')} (${dismissedCount})`
    : `${t('restoreAlerts')} (${dismissedCount})`;

  const chips = [];
  if (alertsObj.counts.critical > 0) chips.push(`<span class="badge badge-error">CRITICAL ${alertsObj.counts.critical}</span>`);
  if (alertsObj.counts.warning > 0) chips.push(`<span class="badge badge-warning">WARN ${alertsObj.counts.warning}</span>`);
  el.alertSummaryChips.innerHTML = chips.join('');

  el.alertList.innerHTML = visible
    .map((al) => {
      const title = appState.lang === 'en' ? al.titleEn : al.titleKo;
      const detail = appState.lang === 'en' ? al.detailEn : al.detailKo;
      return `
        <div class="alert-row is-${esc(al.severity)}${al.dismissed ? ' is-dismissed' : ''}">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span class="badge ${al.severity === 'critical' ? 'badge-error' : 'badge-warning'}">${esc(al.severity.toUpperCase())}</span>
              <strong style="font-size:0.86rem;">${esc(title)}</strong>
            </div>
            <p style="font-size:0.79rem;color:var(--ink-2);margin-top:3px;">${esc(detail)}</p>
          </div>
          <div style="display:flex;gap:6px;flex:none;">
            ${al.targetTab ? `<button type="button" class="btn btn-sm" data-alert-jump="${esc(al.targetTab)}" data-alert-item="${esc(al.itemId || '')}">${esc(t('viewTarget'))}</button>` : ''}
            ${!al.dismissed ? `<button type="button" class="btn btn-ghost btn-sm" data-alert-dismiss="${esc(al.id)}">${esc(t('dismissAlert'))}</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');

  el.alertList.querySelectorAll('[data-alert-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.alertJump;
      const itemId = btn.dataset.alertItem;
      setActiveView(targetTab);
      if (itemId) openInspector(itemId);
    });
  });

  el.alertList.querySelectorAll('[data-alert-dismiss]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const { data } = await apiFetch('/api/alerts/dismiss', {
          method: 'POST',
          body: JSON.stringify({ alertId: btn.dataset.alertDismiss }),
        });
        appState.data.alerts = data;
        renderNavBadges();
        renderAlertCenter();
        toast.push({ text: t('toastAlertDismissed'), tone: 'ok', duration: 2600 });
      } catch (err) {
        toast.push({ text: err.message, tone: 'err' });
      }
    });
  });
}

function renderSparklines() {
  const sys = appState.data?.system;
  if (!sys) return;
  const recent = appState.data?.telemetry?.recent || [];
  const diskPct = sys.diskTotalGb > 0 ? Math.round((sys.diskUsedGb / sys.diskTotalGb) * 1000) / 10 : 0;
  const ramPct = sys.ramTotalGb > 0 ? Math.round((sys.ramUsedGb / sys.ramTotalGb) * 1000) / 10 : 0;
  const vramGb = (sys.vramUsedMb || 0) / 1024;
  const vramTotalGb = (sys.vramTotalMb || 0) / 1024;

  renderSparklineCard(el.sparkCpu, {
    title: t('sparkCpuTitle'),
    valueText: `${Number(sys.cpuLoadPct || 0).toFixed(1)}%`,
    subText: t('uptimeLabel', { h: Number(sys.uptimeHours || 0).toFixed(1) }),
    series: recent.map((s) => s.cpuPct),
    maxValue: 100,
    colorVar: '--accent',
    unit: '%',
    peakLabel: t('sparkPeak'),
  });

  renderSparklineCard(el.sparkRam, {
    title: t('sparkRamTitle'),
    valueText: `${ramPct}%`,
    subText: `${Number(sys.ramUsedGb || 0).toFixed(1)} / ${Number(sys.ramTotalGb || 0).toFixed(0)} GB · Commit ${Number(sys.commitUsedGb || 0).toFixed(0)} GB`,
    series: recent.map((s) => s.ramPct),
    maxValue: 100,
    colorVar: ramPct >= 90 ? '--danger' : ramPct >= 82 ? '--warn' : '--seg-wsl',
    unit: '%',
    peakLabel: t('sparkPeak'),
  });

  const gpuExtras = [];
  if (typeof sys.gpuTempC === 'number') gpuExtras.push(`${sys.gpuTempC}°C`);
  if (typeof sys.gpuPowerW === 'number') gpuExtras.push(`${sys.gpuPowerW}W`);
  if (sys.npu) gpuExtras.push(`NPU ${sys.npu.utilPct ?? 0}%`);

  renderSparklineCard(el.sparkGpu, {
    title: t('sparkGpuTitle'),
    valueText: vramTotalGb > 0 ? `${vramGb.toFixed(1)} / ${vramTotalGb.toFixed(0)} GB` : '--',
    subText: gpuExtras.length ? gpuExtras.join(' · ') : sys.gpuName || t('gpuNoStats'),
    series: recent.map((s) => (s.vramTotalMb > 0 && s.vramUsedMb != null ? Math.round((s.vramUsedMb / s.vramTotalMb) * 1000) / 10 : null)),
    maxValue: 100,
    colorVar: '--seg-ai',
    unit: '%',
    badgeText: typeof sys.gpuUtilPct === 'number' ? `GPU ${sys.gpuUtilPct}%` : '',
    badgeClass: 'badge-standby',
    peakLabel: t('sparkPeak'),
  });

  renderSparklineCard(el.sparkDisk, {
    title: t('sparkDiskTitle'),
    valueText: `${diskPct}%`,
    subText: `C: ${Number(sys.diskUsedGb || 0).toFixed(1)} / ${Number(sys.diskTotalGb || 0).toFixed(1)} GB`,
    series: recent.map((s) => s.diskPct),
    maxValue: 100,
    colorVar: diskPct >= 90 ? '--danger' : diskPct >= 85 ? '--warn' : '--seg-dev',
    unit: '%',
    badgeText: diskPct >= 90 ? 'CRIT' : diskPct >= 85 ? 'WARN' : 'OK',
    badgeClass: diskPct >= 90 ? 'badge-error' : diskPct >= 85 ? 'badge-warning' : 'badge-running',
    peakLabel: t('sparkPeak'),
  });
}

function renderBatteryBanner() {
  const { system, profiles } = appState.data;
  const shouldSuggest =
    system.powerSource === 'Battery' &&
    profiles.activeMode !== 'on-the-go' &&
    appState.selectedModeId !== 'on-the-go';

  el.batteryBanner.hidden = !shouldSuggest;
  if (shouldSuggest) {
    const curMode = profiles.modes.find((m) => m.id === profiles.activeMode);
    const curName = curMode ? (appState.lang === 'en' ? curMode.nameEn : curMode.nameKo) : profiles.activeMode;
    let ramMb = 0;
    let vramMb = 0;
    for (const it of appState.data.items) {
      if (it.isActive && !it.protected && it.recommendedModes?.['on-the-go'] === false) {
        ramMb += it.ramMb || 0;
        vramMb += it.vramMb || 0;
      }
    }
    el.batteryDesc.textContent = t('batterySuggestDesc', {
      mode: curName,
      ram: formatMb(ramMb),
      vram: formatMb(vramMb),
    });
  }
}

function formatMmSs(totalSec) {
  const s = Math.max(0, Math.floor(Number(totalSec || 0)));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function renderAutoDockBar() {
  const ad = appState.data?.autoDock;
  if (!ad) return;
  const cfg = ad.config || {};

  el.adEnabled.checked = Boolean(cfg.enabled);
  const delayVal = String(cfg.delaySeconds || 300);
  if ([...el.adDelay.options].some((o) => o.value === delayVal)) {
    el.adDelay.value = delayVal;
  }

  let badgeText = t('adPhaseDisabled');
  let badgeClass = 'badge-stopped';
  if (ad.phase === 'initializing') badgeText = t('adPhaseInit');
  else if (ad.phase === 'waiting-hardware') {
    badgeText = t('adPhaseWaitingHw');
    badgeClass = 'badge-warning';
  } else if (ad.phase === 'active-in-target') {
    badgeText = t('adPhaseActive');
    badgeClass = 'badge-running';
  } else if (ad.phase === 'triggering') {
    badgeText = t('adPhaseTriggering');
    badgeClass = 'badge-standby';
  } else if (ad.phase === 'countdown') {
    badgeText = t('adPhaseCountdown', { rem: formatMmSs(ad.remainingSec) });
    badgeClass = 'badge-standby';
  }
  el.adPhaseBadge.textContent = badgeText;
  el.adPhaseBadge.className = `badge num ${badgeClass}`;

  el.adAcPill.textContent = ad.onAc ? t('adAcOn') : t('adAcOff');
  el.adAcPill.className = `badge ${ad.onAc ? 'badge-running' : 'badge-stopped'}`;

  const rawHdmi = ad.matchedHdmi || ad.hdmiDisplays?.[0] || null;
  if (ad.matchedHdmi) {
    const label = appState.privacyMask ? 'HDMI-DUMMY' : ad.matchedHdmi.name || ad.matchedHdmi.mfr || 'Display';
    el.adHdmiPill.textContent = t('adHdmiOn', { name: label });
    el.adHdmiPill.className = 'badge badge-running';
  } else {
    el.adHdmiPill.textContent = t('adHdmiOff');
    el.adHdmiPill.className = 'badge badge-stopped';
  }

  if (cfg.enabled && ad.conditionsMet && ad.phase === 'countdown') {
    el.adIdleText.textContent = t('adIdleLabel', {
      elapsed: formatMmSs(ad.effectiveElapsedSec),
      total: formatMmSs(cfg.delaySeconds || 300),
    });
  } else {
    el.adIdleText.textContent = '';
  }

  if (cfg.displayFilter) {
    const shownFilter = appState.privacyMask ? 'HDMI-ID' : cfg.displayFilter;
    el.btnBindHdmi.hidden = false;
    el.btnBindHdmi.textContent = t('adBoundTag', { filter: shownFilter });
    el.btnBindHdmi.dataset.action = 'clear';
  } else if (rawHdmi) {
    const pinName = appState.privacyMask ? 'HDMI-DUMMY' : rawHdmi.name || rawHdmi.mfr || 'HDMI';
    const edidToken = (rawHdmi.instance || '').match(/DISPLAY\\([^\\]+)/i)?.[1] || rawHdmi.name || rawHdmi.mfr || '';
    el.btnBindHdmi.hidden = !edidToken;
    el.btnBindHdmi.textContent = t('adBindCurrent', { name: pinName });
    el.btnBindHdmi.dataset.action = 'bind';
    el.btnBindHdmi.dataset.token = edidToken;
  } else {
    el.btnBindHdmi.hidden = true;
  }
}

async function saveAutoDockPatch(patch, toastMsg = null) {
  try {
    const { data } = await apiFetch('/api/autodock', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
    if (appState.data) {
      appState.data.autoDock = data.autoDock;
      appState.data.profiles = data.profiles;
    }
    renderAutoDockBar();
    if (toastMsg) toast.push({ text: toastMsg, tone: 'ok' });
  } catch (err) {
    toast.push({ text: err.message, tone: 'err' });
  }
}

function renderTelemetryMetricsOnly() {
  const { system, items } = appState.data;
  const cpuShort = system.cpuName ? system.cpuName.replace(/\(R\)|\(TM\)/g, '').trim() : 'CPU';
  el.sysSubtitle.textContent = `${system.os || 'Windows'} · ${cpuShort} (${Number(system.cpuLoadPct ?? 0).toFixed(1)}%)`;

  el.mRam.textContent = `${Number(system.ramUsedGb || 0).toFixed(1)} / ${Number(system.ramTotalGb || 0).toFixed(0)} GB`;
  el.mCommit.textContent = t('commitLabel', {
    used: Number(system.commitUsedGb || 0).toFixed(1),
    total: Number(system.commitTotalGb || 0).toFixed(0),
  });

  if (system.vramTotalMb > 0) {
    el.mVram.textContent = `${(system.vramUsedMb / 1024).toFixed(1)} / ${(system.vramTotalMb / 1024).toFixed(0)} GB`;
    const extras = [];
    if (system.gpuTempC != null) extras.push(`${system.gpuTempC}°C`);
    if (system.gpuPowerW != null) extras.push(`${system.gpuPowerW} W`);
    el.mGpuMeta.textContent = extras.length ? extras.join(' · ') : system.gpuName || t('gpuNoStats');
  } else {
    el.mVram.textContent = '--';
    el.mGpuMeta.textContent = t('gpuNoStats');
  }

  const activeCount = items.filter((i) => i.status === 'running' || i.status === 'standby').length;
  const issueCount = items.filter((i) => i.health === 'error' || i.health === 'warning').length;
  el.mActive.textContent = t('activeOfTotal', { active: activeCount, total: items.length });
  el.mIssues.textContent = issueCount > 0 ? t('issuesCount', { n: issueCount }) : t('noIssues');
  el.mIssues.style.color = issueCount > 0 ? 'var(--warn)' : '';

  const diskPct = system.diskTotalGb > 0 ? Math.round((system.diskUsedGb / system.diskTotalGb) * 100) : 0;
  el.mDisk.textContent = `${diskPct}%`;
  el.mUptime.textContent = t('uptimeLabel', { h: Number(system.uptimeHours || 0).toFixed(1) });
}

function renderTelemetry() {
  const { system, items, categories } = appState.data;
  const isBat = system.powerSource === 'Battery';
  el.powerPill.classList.toggle('is-battery', isBat);
  el.powerLabel.textContent = isBat
    ? t('powerBattery', { pct: system.batteryPct ?? '--' })
    : system.batteryPct != null
      ? `${t('powerAc')} · ${system.batteryPct}%`
      : t('powerAc');

  resourceBar.render({ system, items, categories, t, lang: appState.lang });
  renderTelemetryMetricsOnly();
}

function renderModeSection() {
  const { profiles } = appState.data;
  const selectedMode = profiles.modes.find((m) => m.id === appState.selectedModeId) || profiles.modes[0];
  const isCurrentActive = selectedMode.id === profiles.activeMode;

  modeSwitcher.render({
    modes: profiles.modes,
    selectedModeId: selectedMode.id,
    activeModeId: profiles.activeMode,
    lang: appState.lang,
  });

  el.shiftTitle.textContent = appState.lang === 'en' ? selectedMode.nameEn : selectedMode.nameKo;
  el.shiftDesc.textContent = appState.lang === 'en' ? selectedMode.descEn : selectedMode.descKo;
  el.shiftBadge.textContent = isCurrentActive ? t('modeActiveBadge') : t('modePreviewBadge');
  el.shiftBadge.className = `badge ${isCurrentActive ? 'badge-running' : 'badge-standby'}`;
  el.btnDeleteMode.hidden = Boolean(selectedMode.builtin);
  el.shiftFootnote.textContent = t('shiftFootnote');

  const plan = appState.modePlan;
  if (!plan || plan.actions.length === 0) {
    el.shiftSummary.innerHTML = `<span class="badge badge-running">${esc(t('modeSynced'))}</span>`;
    el.shiftDiffList.innerHTML = `<div class="shift-empty">${esc(t('shiftNoChanges'))}</div>`;
    el.btnApplyMode.disabled = true;
    el.btnApplyMode.textContent = t('modeSynced');
    return;
  }

  const selectedActions = plan.actions.filter((a) => !appState.uncheckedPlanIds.has(a.itemId));
  const stopN = selectedActions.filter((a) => !a.desiredActive).length;
  const startN = selectedActions.filter((a) => a.desiredActive).length;
  const adminN = selectedActions.filter((a) => a.requiresAdmin).length;
  const ramSave = selectedActions.reduce((acc, a) => acc + (a.desiredActive ? 0 : a.ramMb), 0);
  const vramSave = selectedActions.reduce((acc, a) => acc + (a.desiredActive ? 0 : a.vramMb), 0);

  const pills = [];
  if (stopN > 0) pills.push(`<span class="badge badge-warning">${esc(t('shiftStopChip', { n: stopN }))}</span>`);
  if (startN > 0) pills.push(`<span class="badge badge-running">${esc(t('shiftStartChip', { n: startN }))}</span>`);
  if (ramSave >= 32) pills.push(`<span class="badge badge-standby num">${esc(t('shiftRamSave', { val: formatMb(ramSave) }))}</span>`);
  if (vramSave >= 128) pills.push(`<span class="badge badge-standby num">${esc(t('shiftVramSave', { val: formatMb(vramSave) }))}</span>`);
  if (adminN > 0) pills.push(`<span class="badge badge-tag">${esc(t('shiftAdminChip', { n: adminN }))}</span>`);
  el.shiftSummary.innerHTML = pills.join('');

  el.shiftDiffList.innerHTML = plan.actions
    .map((act) => {
      const checked = !appState.uncheckedPlanIds.has(act.itemId);
      const actLabel = actionDisplayLabel(act.actionType);
      const toneClass = act.desiredActive ? 'badge-running' : act.actionType === 'unload' || act.actionType === 'sleep' ? 'badge-standby' : 'badge-warning';
      const adminBadge = act.requiresAdmin ? `<span class="badge badge-tag">${esc(t('badgeAdmin'))}</span>` : '';
      return `
        <div class="shift-diff-row">
          <label>
            <input type="checkbox" data-plan-item="${esc(act.itemId)}" ${checked ? 'checked' : ''}>
            <span class="shift-diff-name">${esc(act.name)}</span>
          </label>
          ${adminBadge}
          <span class="badge ${toneClass}">${esc(actLabel)}</span>
        </div>
      `;
    })
    .join('');

  el.shiftDiffList.querySelectorAll('input[data-plan-item]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.planItem;
      if (cb.checked) appState.uncheckedPlanIds.delete(id);
      else appState.uncheckedPlanIds.add(id);
      renderModeSection();
    });
  });

  el.btnApplyMode.disabled = appState.applyingMode || selectedActions.length === 0;
  el.btnApplyMode.textContent = appState.applyingMode
    ? t('applyingMode')
    : `${t('applyMode')} (${selectedActions.length})`;
}

function renderCategoryChips() {
  const { items, categories } = appState.data;
  const counts = { all: items.length };
  for (const it of items) {
    counts[it.category] = (counts[it.category] || 0) + 1;
  }

  const chips = [
    { id: 'all', label: t('allCategory'), count: counts.all || 0 },
    ...categories.map((c) => ({
      id: c.id,
      label: appState.lang === 'en' ? c.labelEn : c.labelKo,
      count: counts[c.id] || 0,
    })),
  ];

  el.catChips.innerHTML = chips
    .map(
      (c) => `
      <button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${appState.categoryFilter === c.id ? 'true' : 'false'}">
        <span>${esc(c.label)}</span>
        <span class="chip-count">${c.count}</span>
      </button>
    `,
    )
    .join('');

  el.catChips.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.categoryFilter = btn.dataset.cat;
      renderCategoryChips();
      renderServiceDeck();
    });
  });
}

function getFilteredItems() {
  const items = [...(appState.data?.items || [])];
  const q = appState.searchQuery.trim().toLowerCase();

  const filtered = items.filter((it) => {
    if (appState.categoryFilter !== 'all' && it.category !== appState.categoryFilter) return false;
    if (appState.statusFilter === 'active' && !(it.status === 'running' || it.status === 'standby')) return false;
    if (appState.statusFilter === 'stopped' && !(it.status === 'stopped' || it.status === 'disabled' || it.status === 'scheduled')) return false;
    if (appState.statusFilter === 'issues' && !(it.health === 'error' || it.health === 'warning' || it.healthState === 'degraded')) return false;
    if (q) {
      const hay = `${it.displayName} ${it.name} ${it.command || ''} ${(it.ports || []).join(' ')} ${it.trigger || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const statusRank = { running: 0, standby: 1, scheduled: 2, stopped: 3, disabled: 4 };
  filtered.sort((a, b) => {
    if (appState.sortBy === 'memory') {
      const memDiff = b.vramMb + b.ramMb - (a.vramMb + a.ramMb);
      if (memDiff !== 0) return memDiff;
      return (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
    }
    if (appState.sortBy === 'status') {
      const sr = (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9);
      if (sr !== 0) return sr;
      return b.ramMb + b.vramMb - (a.ramMb + a.vramMb);
    }
    return String(a.displayName || a.name).localeCompare(String(b.displayName || b.name));
  });

  return filtered;
}

function renderServiceDeck() {
  const filtered = getFilteredItems();
  el.deckCount.textContent = t('countItems', { n: filtered.length });

  if (filtered.length === 0) {
    el.serviceList.innerHTML = `
      <li class="deck-empty">
        <strong>${esc(t('emptyFilterTitle'))}</strong>
        <p style="font-size:0.84rem;color:var(--ink-3);">${esc(t('emptyFilterDesc'))}</p>
        <button type="button" id="btn-reset-filters" class="btn btn-sm">${esc(t('resetFilters'))}</button>
      </li>
    `;
    document.getElementById('btn-reset-filters')?.addEventListener('click', () => {
      appState.categoryFilter = 'all';
      appState.statusFilter = 'all';
      appState.searchQuery = '';
      el.searchInput.value = '';
      el.statusFilter.value = 'all';
      renderCategoryChips();
      renderServiceDeck();
    });
    return;
  }

  el.serviceList.innerHTML = filtered.map((it) => renderServiceRow(it)).join('');

  el.serviceList.querySelectorAll('.service-row').forEach((row) => {
    const id = row.dataset.itemId;
    const item = appState.data.items.find((x) => x.id === id);
    if (!item) return;

    row.querySelector('[data-inspect]')?.addEventListener('click', () => openInspector(id));

    row.querySelector('[data-act]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = e.currentTarget.dataset.act;
      runSingleAction(item, act);
    });

    const wrap = row.querySelector('.u433-sw-wrap');
    const cb = row.querySelector('.u433-in');
    if (wrap && cb) {
      wrap.addEventListener('pointerdown', () => {
        if (!cb.disabled) wrap.classList.add('is-press');
      });
      const release = () => wrap.classList.remove('is-press');
      wrap.addEventListener('pointerup', release);
      wrap.addEventListener('pointercancel', release);
      wrap.addEventListener('pointerleave', release);

      cb.addEventListener('change', () => {
        if (item.protected) {
          cb.checked = item.isActive;
          toast.push({ text: t('toastProtected'), tone: 'warn' });
          return;
        }
        runSingleAction(item, resolveToggleAction(item, cb.checked));
      });
    }
  });
}

function renderServiceRow(it) {
  const icon = Object.hasOwn(CATEGORY_ICONS, it.category) ? CATEGORY_ICONS[it.category] : CATEGORY_ICONS['desktop-tray'];
  const statusText = it.supportsSleepWake && it.gatewayState === 'sleeping' ? t('badgeSleeping') : statusLabel(it.status);
  const statusClass = `badge-${it.status}`;
  const portsText = it.ports?.length ? it.ports.map((p) => `:${p}`).join(', ') : '';
  const sourceLabel = sourceTypeLabel(it.sourceType);
  const desc = appState.lang === 'en' ? it.descriptionEn || '' : it.descriptionKo || '';
  const isPending = appState.pendingItemIds.has(it.id);
  const watchedSet = new Set(appState.data?.watchdog?.config?.watchedItemIds || []);

  const badges = [];
  if (it.health === 'error') badges.push(`<span class="badge badge-error">${esc(t('badgeError'))}${it.lastExitCode ? ` (${it.lastExitCode})` : ''}</span>`);
  else if (it.healthState === 'degraded') badges.push(`<span class="badge badge-warning">${esc(t('badgeDegraded'))}</span>`);
  else if (it.health === 'warning') badges.push(`<span class="badge badge-warning">${esc(t('badgeWarning'))}</span>`);
  if (watchedSet.has(it.id)) badges.push(`<span class="badge badge-standby">${esc(t('badgeWatched'))}</span>`);
  if (it.protected) badges.push(`<span class="badge badge-tag">${esc(t('badgeProtected'))}</span>`);
  else if (it.requiresAdmin) badges.push(`<span class="badge badge-tag">${esc(t('badgeAdmin'))}</span>`);

  let quickBtn = '';
  if (it.supportsUnload && it.vramMb > 0) {
    quickBtn = `<button type="button" class="btn btn-sm" data-act="unload" ${isPending ? 'disabled' : ''}>${esc(t('actionUnload'))}</button>`;
  } else if (it.supportsSleepWake) {
    const act = it.gatewayState === 'running' ? 'sleep' : 'wake';
    quickBtn = `<button type="button" class="btn btn-sm" data-act="${act}" ${isPending ? 'disabled' : ''}>${esc(t(act === 'sleep' ? 'actionSleep' : 'actionWake'))}</button>`;
  }

  const swDisabled = isPending || it.protected;

  return `
    <li class="service-row" data-item-id="${esc(it.id)}">
      <div class="svc-main">
        <span class="svc-icon" data-cat="${esc(it.category)}" aria-hidden="true">${icon}</span>
        <div class="svc-info">
          <div class="svc-name-line">
            <button type="button" class="svc-name" data-inspect style="text-align:left;">${esc(it.displayName || it.name)}</button>
            ${badges.join('')}
          </div>
          <div class="svc-meta">
            <span>${esc(sourceLabel)}</span>
            ${portsText ? `<span class="num">${esc(portsText)}</span>` : ''}
            ${it.healthDetail ? `<span style="color:var(--warn);">${esc(it.healthDetail)}</span>` : ''}
            ${desc ? `<span>${esc(maskText(desc))}</span>` : `<span>${esc(it.trigger || '')}</span>`}
          </div>
        </div>
      </div>

      <div class="svc-status-col">
        <span class="badge ${statusClass}">${esc(statusText)}</span>
      </div>

      <div class="svc-resource-col">
        <span class="svc-ram">${it.ramMb > 0 ? esc(formatMb(it.ramMb)) : '—'}</span>
        ${it.vramMb > 0 ? `<span class="svc-vram">VRAM ${esc(formatMb(it.vramMb))}</span>` : ''}
      </div>

      <div class="svc-actions">
        ${quickBtn}
        <button type="button" class="btn btn-ghost btn-sm" data-inspect>${esc(t('inspectBtn'))}</button>
        <label class="u433-sw-wrap${swDisabled ? ' is-disabled' : ''}" title="${esc(it.displayName)}">
          <input class="u433-in" type="checkbox" role="switch" aria-label="${esc(it.displayName)}" ${it.isActive ? 'checked' : ''} ${swDisabled ? 'disabled' : ''}>
          <span class="u433-sw" aria-hidden="true"></span>
        </label>
      </div>
    </li>
  `;
}

// === View 3: AI · GPU · NPU · WSL ===

function renderAcceleratorBanner() {
  const sys = appState.data?.system;
  if (!sys) return;
  const vramPct = sys.vramTotalMb > 0 ? Math.round((sys.vramUsedMb / sys.vramTotalMb) * 1000) / 10 : 0;

  el.accelBanner.innerHTML = `
    <div class="accel-box">
      <span class="metric-label">${esc(sys.gpuName || 'GPU')}</span>
      <span class="accel-kpi num">${sys.vramTotalMb > 0 ? `${(sys.vramUsedMb / 1024).toFixed(1)} / ${(sys.vramTotalMb / 1024).toFixed(0)} GB` : '--'}</span>
      <span class="metric-meta num">VRAM ${vramPct}% · ${esc(t('gpuUtilLabel'))} ${sys.gpuUtilPct ?? '--'}%</span>
    </div>
    <div class="accel-box">
      <span class="metric-label">Thermal &amp; Power</span>
      <span class="accel-kpi num">${sys.gpuTempC != null ? `${sys.gpuTempC}°C` : '--'}</span>
      <span class="metric-meta num">${sys.gpuPowerW != null ? `${sys.gpuPowerW} W` : '--'}</span>
    </div>
    ${
      sys.npu
        ? `<div class="accel-box">
            <span class="metric-label">${esc(t('npuLabel'))}</span>
            <span class="accel-kpi num">${sys.npu.utilPct ?? 0}%</span>
            <span class="metric-meta num">${esc(sys.npu.name)}${sys.npu.tempC != null ? ` · ${sys.npu.tempC}°C` : ''} · ${sys.npu.powerW ?? 0} W</span>
          </div>`
        : ''
    }
  `;
}

function renderAiGpuView() {
  if (!appState.data) return;
  renderAcceleratorBanner();

  const items = appState.data.items || [];
  const aiItems = items.filter((i) => i.category === 'ai-llm');
  el.aiEnginesSub.textContent = t('countItems', { n: aiItems.length });

  if (aiItems.length === 0) {
    el.aiCardsGrid.innerHTML = `<div class="glass-panel" style="padding:24px;color:var(--ink-2);">${esc(t('aiEmptyDesc'))}</div>`;
  } else {
    el.aiCardsGrid.innerHTML = aiItems
      .map((it) => {
        const hm = it.healthMeta || {};
        const isPending = appState.pendingItemIds.has(it.id);
        let badge = `<span class="badge badge-${esc(it.status)}">${esc(statusLabel(it.status))}</span>`;
        if (it.modelLoaded) badge = `<span class="badge badge-running">${esc(t('aiLoaded'))}</span>`;
        else if (it.supportsSleepWake && it.gatewayState === 'sleeping') badge = `<span class="badge badge-standby">${esc(t('aiSleeping'))}</span>`;
        else if (it.supportsUnload && !it.modelLoaded && it.status === 'standby') badge = `<span class="badge badge-standby">${esc(t('aiStandby'))}</span>`;

        const ctxText = hm.max_context ? `${Math.round(hm.max_context / 1024)}K` : '—';
        const idleText = hm.idle_timeout_seconds ? `${hm.idle_seconds ?? 0}s / ${hm.idle_timeout_seconds}s` : '—';
        const memExtra = typeof hm.active_memories === 'number' ? `<div><span>${esc(t('aiMemories'))}</span><strong class="num">${hm.active_memories}</strong></div>` : `<div><span>${esc(t('aiContext'))}</span><strong class="num">${esc(ctxText)}</strong></div>`;
        const stateExtra = it.supportsSleepWake
          ? `<div><span>${esc(t('aiGatewayState'))}</span><strong>${esc(it.gatewayState || 'sleeping')}</strong></div>`
          : `<div><span>${esc(t('aiIdleTimer'))}</span><strong class="num">${esc(idleText)}</strong></div>`;

        const actionBtns = [];
        if (it.supportsUnload && it.modelLoaded) {
          actionBtns.push(`<button type="button" class="btn btn-sm" data-ai-act="unload" data-ai-id="${esc(it.id)}" ${isPending ? 'disabled' : ''}>${esc(t('actionUnload'))}</button>`);
        }
        if (it.supportsSleepWake) {
          const act = it.gatewayState === 'running' ? 'sleep' : 'wake';
          actionBtns.push(`<button type="button" class="btn btn-primary btn-sm" data-ai-act="${act}" data-ai-id="${esc(it.id)}" ${isPending ? 'disabled' : ''}>${esc(t(act === 'sleep' ? 'actionSleep' : 'actionWake'))}</button>`);
        }
        if (!it.requiresAdmin && it.sourceType === 'task' && it.status !== 'disabled') {
          actionBtns.push(`<button type="button" class="btn btn-sm" data-ai-act="restart" data-ai-id="${esc(it.id)}" ${isPending ? 'disabled' : ''}>${esc(t('actionRestart'))}</button>`);
        }
        actionBtns.push(`<button type="button" class="btn btn-ghost btn-sm" data-ai-inspect="${esc(it.id)}">${esc(t('inspectBtn'))}</button>`);

        return `
          <article class="glass-panel ai-card">
            <div class="ai-card-head">
              <div style="min-width:0;">
                <h3 style="font-size:0.95rem;">${esc(it.displayName || it.name)}</h3>
                <div class="num" style="font-size:0.78rem;color:var(--ink-3);margin-top:2px;">${it.ports?.length ? esc(it.ports.map((p) => `:${p}`).join(', ')) : esc(it.trigger)}</div>
              </div>
              ${badge}
            </div>
            <div class="ai-card-meta">
              <div><span>RAM</span><strong class="num">${esc(formatMb(it.ramMb))}</strong></div>
              <div><span>VRAM</span><strong class="num">${esc(formatMb(it.vramMb))}</strong></div>
              ${memExtra}
              ${stateExtra}
            </div>
            <div class="ai-card-actions">${actionBtns.join('')}</div>
          </article>
        `;
      })
      .join('');

    el.aiCardsGrid.querySelectorAll('[data-ai-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = appState.data.items.find((x) => x.id === btn.dataset.aiId);
        if (item) runSingleAction(item, btn.dataset.aiAct);
      });
    });
    el.aiCardsGrid.querySelectorAll('[data-ai-inspect]').forEach((btn) => {
      btn.addEventListener('click', () => openInspector(btn.dataset.aiInspect));
    });
  }

  const wsl = items.find((i) => i.sourceType === 'wsl');
  if (!wsl) {
    el.wslSection.hidden = true;
    return;
  }
  el.wslSection.hidden = false;
  const wslPending = appState.pendingItemIds.has(wsl.id);
  el.wslSection.innerHTML = `
    <div style="display:flex;align-items:center;gap:14px;min-width:0;">
      <span class="svc-icon" data-cat="virtualization" aria-hidden="true">${CATEGORY_ICONS.virtualization}</span>
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h3 style="font-size:0.98rem;">${esc(wsl.displayName)}</h3>
          <span class="badge badge-${esc(wsl.status)}">${esc(statusLabel(wsl.status))}</span>
        </div>
        <p style="font-size:0.82rem;color:var(--ink-2);margin-top:3px;">${esc(wsl.isActive ? t('wslRunningDesc') : t('wslStoppedDesc'))} · RAM ${esc(formatMb(wsl.ramMb))}</p>
      </div>
    </div>
    <div style="display:flex;gap:8px;">
      <button type="button" class="btn btn-sm" id="btn-wsl-toggle" ${wslPending ? 'disabled' : ''}>${esc(wsl.isActive ? t('actionShutdown') : t('actionStart'))}</button>
      <button type="button" class="btn btn-ghost btn-sm" id="btn-wsl-inspect">${esc(t('inspectBtn'))}</button>
    </div>
  `;
  document.getElementById('btn-wsl-toggle')?.addEventListener('click', () => {
    runSingleAction(wsl, wsl.isActive ? 'shutdown' : 'start');
  });
  document.getElementById('btn-wsl-inspect')?.addEventListener('click', () => openInspector(wsl.id));
}

// === View 4: Network · Tailscale Serve · Watchdog ===

function renderNetworkWatchdogView() {
  if (!appState.data) return;

  // Watchdog controls
  const wd = appState.data.watchdog?.config || {};
  const watchedCount = (wd.watchedItemIds || []).length;
  el.watchdogControls.innerHTML = `
    <label class="wd-field">
      <input type="checkbox" id="wd-auto-heal" ${wd.autoHealEnabled ? 'checked' : ''}>
      <span>${esc(t('wdAutoHeal'))}</span>
    </label>
    <label class="wd-field">
      <input type="checkbox" id="wd-desktop-notify" ${wd.desktopNotifyEnabled ? 'checked' : ''}>
      <span>${esc(t('wdDesktopNotify'))}</span>
    </label>
    <label class="wd-field">
      <span>${esc(t('wdMinSeverity'))}</span>
      <select id="wd-severity" class="glass-select ad-select">
        <option value="critical" ${wd.notifyMinSeverity === 'critical' ? 'selected' : ''}>Critical</option>
        <option value="warning" ${wd.notifyMinSeverity === 'warning' ? 'selected' : ''}>Warning</option>
        <option value="info" ${wd.notifyMinSeverity === 'info' ? 'selected' : ''}>Info</option>
      </select>
    </label>
    <span class="badge badge-standby num">${esc(t('wdWatchedCount', { n: watchedCount }))}</span>
  `;

  document.getElementById('wd-auto-heal')?.addEventListener('change', (e) => {
    saveWatchdogPatch({ autoHealEnabled: e.target.checked });
  });
  document.getElementById('wd-desktop-notify')?.addEventListener('change', (e) => {
    saveWatchdogPatch({ desktopNotifyEnabled: e.target.checked });
  });
  document.getElementById('wd-severity')?.addEventListener('change', (e) => {
    saveWatchdogPatch({ notifyMinSeverity: e.target.value });
  });

  const wdEvents = appState.data.watchdog?.events || [];
  el.watchdogEvents.innerHTML =
    wdEvents.length === 0
      ? `<div style="font-size:0.8rem;color:var(--ink-3);">${esc(t('wdNoEvents'))}</div>`
      : wdEvents
          .slice(0, 6)
          .map(
            (ev) => `
          <div class="audit-row" style="padding:6px 4px;">
            <span><strong>${esc(ev.name)}</strong> · ${esc(ev.action)} — ${esc(ev.message)}</span>
            <span class="badge ${ev.ok ? 'badge-running' : 'badge-warning'} num">${esc(new Date(ev.at).toLocaleTimeString())}</span>
          </div>`,
          )
          .join('');

  // Tailscale Serve Proxy Map
  const net = appState.data.network || { serveEntries: [], listeners: [], summary: {} };
  const s = net.summary || {};
  el.serveSummary.textContent = t('serveSummaryText', {
    total: s.totalServe || 0,
    ok: s.healthyServe || 0,
    bad: s.danglingServe || 0,
  });

  if (!net.serveEntries || net.serveEntries.length === 0) {
    el.serveList.innerHTML = `<div style="font-size:0.84rem;color:var(--ink-3);">${esc(t('serveEmpty'))}</div>`;
  } else {
    el.serveList.innerHTML = net.serveEntries
      .map((e) => {
        const shownHost = appState.privacyMask ? '<private-mesh>' : e.host;
        const ok = e.status === 'healthy';
        return `
          <div class="serve-row${ok ? '' : ' is-dangling'}">
            <div style="min-width:0;">
              <div class="num" style="font-weight:600;">${esc(`${e.scheme}://${shownHost}:${e.externalPort}${e.mountPath}`)} → 127.0.0.1:${e.targetPort}</div>
              <div style="font-size:0.77rem;color:var(--ink-2);margin-top:2px;">${esc(e.scope)} · ${esc(e.matchedItemName || '—')}</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <span class="badge ${ok ? 'badge-running' : 'badge-warning'}">${esc(ok ? t('serveHealthy') : t('serveDangling'))}</span>
              ${e.matchedItemId ? `<button type="button" class="btn btn-ghost btn-sm" data-net-inspect="${esc(e.matchedItemId)}">${esc(t('inspectBtn'))}</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
    el.serveList.querySelectorAll('[data-net-inspect]').forEach((btn) => {
      btn.addEventListener('click', () => openInspector(btn.dataset.netInspect));
    });
  }

  // Port binding security audit table
  el.portAuditSummary.textContent = t('portAuditSummaryText', {
    total: s.totalListeners || 0,
    local: s.loopbackListeners || 0,
    wild: s.wildcardListeners || 0,
  });

  const rows = (net.listeners || []).filter((l) => {
    if (appState.portScopeFilter === 'all') return true;
    return l.bindingScope === appState.portScopeFilter;
  });

  el.portAuditBody.innerHTML = rows
    .map((l) => {
      const addrShown = appState.privacyMask ? maskText(l.address) : l.address;
      const scopeBadge =
        l.bindingScope === 'wildcard'
          ? 'badge-warning'
          : l.bindingScope === 'loopback'
            ? 'badge-running'
            : 'badge-standby';
      return `
        <tr>
          <td class="num" style="font-weight:600;">:${l.port}</td>
          <td class="mono" style="font-size:0.78rem;">${esc(addrShown)}</td>
          <td><span class="badge ${scopeBadge}">${esc(l.bindingScope)}</span></td>
          <td>${l.itemId ? `<button type="button" class="svc-name" data-port-inspect="${esc(l.itemId)}" style="font-size:0.82rem;text-align:left;">${esc(l.itemName || l.processName)}</button>` : esc(l.processName)}</td>
          <td><span class="badge ${l.health === 'error' ? 'badge-error' : l.health === 'warning' ? 'badge-warning' : 'badge-running'}">${esc(l.health || 'ok')}</span></td>
        </tr>
      `;
    })
    .join('');

  el.portAuditBody.querySelectorAll('[data-port-inspect]').forEach((btn) => {
    btn.addEventListener('click', () => openInspector(btn.dataset.portInspect));
  });
}

async function saveWatchdogPatch(patch) {
  try {
    const { data } = await apiFetch('/api/watchdog', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
    if (appState.data) appState.data.watchdog = data;
    renderNetworkWatchdogView();
    renderServiceDeck();
    toast.push({ text: t('toastWatchdogSaved'), tone: 'ok', duration: 2800 });
  } catch (err) {
    toast.push({ text: err.message, tone: 'err' });
  }
}

// === Actions ===

function resolveToggleAction(item, desiredOn) {
  if (item.supportsSleepWake) return desiredOn ? 'wake' : 'sleep';
  if (item.sourceType === 'wsl') return desiredOn ? 'start' : 'shutdown';
  if (item.sourceType === 'service' || item.sourceType === 'listener') return desiredOn ? 'start' : 'stop';
  return desiredOn ? 'enable' : 'disable';
}

function reverseAction(item, action) {
  if (action === 'enable') return 'disable';
  if (action === 'disable') return 'enable';
  if (action === 'sleep') return 'wake';
  if (action === 'wake') return 'sleep';
  if (action === 'start') return item.sourceType === 'wsl' ? 'shutdown' : 'stop';
  if (action === 'stop' || action === 'shutdown') return 'start';
  return null;
}

async function runSingleAction(item, action, { allowUndo = true } = {}) {
  appState.pendingItemIds.add(item.id);
  renderServiceDeck();
  if (appState.activeView === 'ai-gpu') renderAiGpuView();
  try {
    const { data } = await apiFetch('/api/action', {
      method: 'POST',
      body: JSON.stringify({ itemId: item.id, action }),
    });
    if (data.state) appState.data = data.state;
    await fetchModePlan(appState.selectedModeId);

    const res = data.result;
    if (res?.ok) {
      const undoAct = allowUndo ? reverseAction(item, action) : null;
      toast.push({
        text: `${item.displayName}: ${actionDisplayLabel(action)}`,
        tone: 'ok',
        onUndo: undoAct
          ? async () => {
              const latest = appState.data.items.find((x) => x.id === item.id);
              if (latest) await runSingleAction(latest, undoAct, { allowUndo: false });
            }
          : null,
      });
    } else if (res?.code === 'ADMIN_REQUIRED') {
      toast.push({ text: t('toastAdminNeeded'), tone: 'warn', duration: 6500 });
      openInspector(item.id, res.adminCommand);
    } else {
      toast.push({ text: res?.message || 'Action could not be completed', tone: 'err' });
    }
  } catch (err) {
    toast.push({ text: err.message, tone: 'err' });
  } finally {
    appState.pendingItemIds.delete(item.id);
    renderAll();
  }
}

async function applySelectedMode() {
  const plan = appState.modePlan;
  if (!plan || plan.actions.length === 0) return;

  const selectedIds = plan.actions.filter((a) => !appState.uncheckedPlanIds.has(a.itemId)).map((a) => a.itemId);
  if (selectedIds.length === 0) return;

  const prevModeId = appState.data.profiles.activeMode;
  appState.applyingMode = true;
  renderModeSection();

  try {
    const { data } = await apiFetch('/api/mode/apply', {
      method: 'POST',
      body: JSON.stringify({ modeId: appState.selectedModeId, selectedItemIds: selectedIds }),
    });
    if (data.state) appState.data = data.state;
    await fetchModePlan(appState.selectedModeId);

    const modeObj = appState.data.profiles.modes.find((m) => m.id === appState.selectedModeId);
    const modeLabel = modeObj ? (appState.lang === 'en' ? modeObj.nameEn : modeObj.nameKo) : appState.selectedModeId;

    const succeeded = (data.results || []).filter((r) => r.ok);
    const undoFn =
      succeeded.length > 0
        ? async () => {
            try {
              for (const step of succeeded) {
                const latest = appState.data.items.find((x) => x.id === step.itemId);
                const rev = latest ? reverseAction(latest, step.actionType) : null;
                if (latest && rev) {
                  await apiFetch('/api/action', {
                    method: 'POST',
                    body: JSON.stringify({ itemId: latest.id, action: rev }),
                  });
                }
              }
              await apiFetch('/api/mode/apply', {
                method: 'POST',
                body: JSON.stringify({ modeId: prevModeId, selectedItemIds: [] }),
              });
              appState.selectedModeId = prevModeId;
              await fetchState(true);
              toast.push({ text: t('toastUndoApplied'), tone: 'ok' });
            } catch (err) {
              toast.push({ text: err.message, tone: 'err' });
            }
          }
        : null;

    if (data.skippedOrBlockedCount > 0) {
      toast.push({
        text: t('toastModePartial', { mode: modeLabel, ok: data.appliedCount, skip: data.skippedOrBlockedCount }),
        tone: 'warn',
        duration: 7000,
        onUndo: undoFn,
      });
    } else {
      toast.push({
        text: t('toastModeApplied', { mode: modeLabel, ok: data.appliedCount }),
        tone: 'ok',
        duration: 6500,
        onUndo: undoFn,
      });
    }
  } catch (err) {
    toast.push({ text: err.message, tone: 'err' });
  } finally {
    appState.applyingMode = false;
    renderAll();
  }
}

// === Inspector Dialog + Safe Live Log Tailer ===

async function loadInspectorLogs(itemId, fileIndex = null) {
  const pre = document.getElementById('insp-log-pre');
  const sel = document.getElementById('insp-log-select');
  const note = document.getElementById('insp-log-note');
  if (!pre) return;
  pre.textContent = 'Loading…';
  try {
    const qs = new URLSearchParams({ itemId, lines: '80', mask: appState.privacyMask ? '1' : '0' });
    if (fileIndex !== null && fileIndex !== undefined && fileIndex !== '') {
      qs.set('fileIndex', String(fileIndex));
    }
    const { data } = await apiFetch(`/api/logs?${qs.toString()}`);
    if (sel) {
      sel.innerHTML = (data.files || [])
        .map((f, idx) => {
          const optVal = f.index ?? idx;
          const isSel = data.activeIndex !== undefined ? optVal === data.activeIndex : f.name === data.activeFile;
          return `<option value="${esc(optVal)}" ${isSel ? 'selected' : ''}>${esc(f.name)} (${Math.max(1, Math.round(f.sizeBytes / 1024))} KB)</option>`;
        })
        .join('');
      sel.hidden = !data.files || data.files.length === 0;
    }
    if (!data.lines || data.lines.length === 0) {
      pre.textContent = t('inspLogsEmpty');
      if (note) note.textContent = '';
    } else {
      pre.textContent = data.lines.join('\n');
      pre.scrollTop = pre.scrollHeight;
      if (note) note.textContent = data.truncated ? t('inspLogsTruncated') : '';
    }
  } catch (err) {
    pre.textContent = err.message;
  }
}

function openInspector(itemId, explicitAdminCmd = null) {
  appState.inspectedItemId = itemId;
  appState.inspectedLogFileIndex = null;
  renderInspectorContent(itemId, explicitAdminCmd);
  if (!el.inspectorDialog.open) {
    el.inspectorDialog.showModal();
  }
  loadInspectorLogs(itemId);
}

function renderInspectorContent(itemId, explicitAdminCmd = null) {
  const item = appState.data?.items.find((x) => x.id === itemId);
  if (!item) return;

  el.inspTitle.textContent = item.displayName || item.name;
  el.inspSub.textContent = `${sourceTypeLabel(item.sourceType)} · ${categoryLabel(item.category)}`;

  const modes = appState.data.profiles.modes;
  const modeChecksHtml = modes
    .map((m) => {
      const hasOv = Object.prototype.hasOwnProperty.call(m.overrides || {}, item.id);
      const checked = hasOv ? Boolean(m.overrides[item.id]) : Boolean(item.recommendedModes?.[m.id] ?? true);
      const label = appState.lang === 'en' ? m.nameEn : m.nameKo;
      return `
        <label class="mode-check-pill">
          <input type="checkbox" data-ov-mode="${esc(m.id)}" ${checked ? 'checked' : ''} ${item.protected ? 'disabled' : ''}>
          <span>${esc(label)}</span>
        </label>
      `;
    })
    .join('');

  const watched = new Set(appState.data?.watchdog?.config?.watchedItemIds || []).has(item.id);
  const adminCmd = explicitAdminCmd || item.adminCommand || '';

  const healthMetaHtml = item.healthMeta
    ? `<div>
        <div style="font-size:0.82rem;color:var(--ink-3);margin-bottom:6px;">${esc(t('inspHealthTitle'))}</div>
        <pre class="code-block">${esc(maskText(JSON.stringify({ endpoint: item.healthMeta.endpoint, status: item.healthMeta.httpStatus, healthState: item.healthMeta.healthState, detail: item.healthMeta.healthDetail, model: item.healthMeta.model, loaded: item.healthMeta.loaded, backend_state: item.healthMeta.backend_state, idle_seconds: item.healthMeta.idle_seconds, auth_valid: item.healthMeta.auth_valid, active_memories: item.healthMeta.active_memories, version: item.healthMeta.version }, null, 2)))}</pre>
      </div>`
    : '';

  el.inspBody.innerHTML = `
    <dl class="meta-grid">
      <dt>${esc(t('inspStatus'))}</dt>
      <dd><span class="badge badge-${esc(item.status)}">${esc(statusLabel(item.status))}</span>${item.healthState === 'degraded' ? ` <span class="badge badge-warning">${esc(t('badgeDegraded'))}: ${esc(item.healthDetail || '')}</span>` : ''}</dd>
      <dt>${esc(t('inspTrigger'))}</dt>
      <dd>${esc(item.trigger || '—')}</dd>
      <dt>${esc(t('inspPorts'))}</dt>
      <dd class="num">${item.ports?.length ? esc(item.ports.map((p) => `${maskText(item.listenAddresses?.[p] || '127.0.0.1')}:${p}`).join(', ')) : '—'}</dd>
      <dt>${esc(t('inspMemory'))}</dt>
      <dd class="num">RAM ${esc(formatMb(item.ramMb))}${item.commitMb ? ` · Commit ${esc(formatMb(item.commitMb))}` : ''}${item.vramMb ? ` · VRAM ${esc(formatMb(item.vramMb))}` : ''}</dd>
      ${item.lastExitCode != null ? `<dt>${esc(t('inspExitCode'))}</dt><dd class="num">${esc(item.lastExitCode)}</dd>` : ''}
    </dl>

    ${healthMetaHtml}

    <div>
      <div style="font-size:0.82rem;color:var(--ink-3);margin-bottom:6px;">${esc(t('inspCommand'))}</div>
      <pre class="code-block">${esc(maskText(item.command || '—'))}</pre>
    </div>

    <div class="log-viewer-box">
      <div class="log-toolbar">
        <span style="font-size:0.82rem;font-weight:600;">${esc(t('inspLogsTitle'))}</span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <select id="insp-log-select" class="glass-select ad-select" hidden></select>
          <button type="button" id="btn-log-refresh" class="btn btn-sm">${esc(t('inspLogsRefresh'))}</button>
        </div>
      </div>
      <pre id="insp-log-pre" class="log-pre">Loading…</pre>
      <span id="insp-log-note" style="font-size:0.74rem;color:var(--ink-3);"></span>
    </div>

    <div>
      <label class="mode-check-pill" style="margin-bottom:10px;">
        <input type="checkbox" id="insp-watch-toggle" ${watched ? 'checked' : ''} ${item.protected ? 'disabled' : ''}>
        <span>${esc(t('wdWatchToggle'))}</span>
      </label>
      <div style="font-size:0.84rem;font-weight:600;margin-bottom:4px;">${esc(t('inspModeTitle'))}</div>
      <p style="font-size:0.78rem;color:var(--ink-3);margin-bottom:10px;">${esc(t('inspModeHint'))}</p>
      <div class="mode-check-row">${modeChecksHtml}</div>
    </div>

    ${
      adminCmd
        ? `<div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
              <span style="font-size:0.82rem;font-weight:600;color:var(--warn);">${esc(t('inspAdminTitle'))}</span>
              <button type="button" id="btn-copy-admin" class="btn btn-sm">${esc(t('inspCopyCmd'))}</button>
            </div>
            <pre class="code-block">${esc(adminCmd)}</pre>
          </div>`
        : ''
    }
  `;

  document.getElementById('insp-watch-toggle')?.addEventListener('change', (e) => {
    saveWatchdogPatch({ toggleItemId: item.id, watched: e.target.checked });
  });

  document.getElementById('insp-log-select')?.addEventListener('change', (e) => {
    appState.inspectedLogFileIndex = e.target.value;
    loadInspectorLogs(item.id, appState.inspectedLogFileIndex);
  });

  document.getElementById('btn-log-refresh')?.addEventListener('click', () => {
    loadInspectorLogs(item.id, appState.inspectedLogFileIndex);
  });

  el.inspBody.querySelectorAll('input[data-ov-mode]').forEach((cb) => {
    cb.addEventListener('change', async () => {
      try {
        const { data } = await apiFetch('/api/profiles/override', {
          method: 'POST',
          body: JSON.stringify({ modeId: cb.dataset.ovMode, itemId: item.id, enabled: cb.checked }),
        });
        appState.data.profiles = data.profiles;
        await fetchModePlan(appState.selectedModeId);
        renderModeSection();
      } catch (err) {
        toast.push({ text: err.message, tone: 'err' });
      }
    });
  });

  document.getElementById('btn-copy-admin')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(adminCmd);
      toast.push({ text: t('toastCopied'), tone: 'ok' });
    } catch {
      toast.push({ text: adminCmd, tone: 'warn' });
    }
  });

  const footerBtns = [];
  if (item.supportsUnload && item.vramMb > 0) {
    footerBtns.push(`<button type="button" class="btn btn-sm" id="insp-act-unload">${esc(t('actionUnload'))}</button>`);
  }
  if (item.supportsSleepWake) {
    const act = item.gatewayState === 'running' ? 'sleep' : 'wake';
    footerBtns.push(`<button type="button" class="btn btn-sm" id="insp-act-gw">${esc(t(act === 'sleep' ? 'actionSleep' : 'actionWake'))}</button>`);
  }
  if (!item.protected && !item.requiresAdmin && (item.sourceType === 'task' || item.sourceType === 'wsl' || item.startupKind === 'startup-folder')) {
    footerBtns.push(`<button type="button" class="btn btn-sm" id="insp-act-restart">${esc(t('actionRestart'))}</button>`);
  }
  footerBtns.push(`<button type="button" class="btn" id="insp-close-btn">${esc(t('close'))}</button>`);
  el.inspFooter.innerHTML = footerBtns.join('');

  document.getElementById('insp-act-unload')?.addEventListener('click', () => runSingleAction(item, 'unload'));
  document.getElementById('insp-act-gw')?.addEventListener('click', () => runSingleAction(item, item.gatewayState === 'running' ? 'sleep' : 'wake'));
  document.getElementById('insp-act-restart')?.addEventListener('click', () => runSingleAction(item, 'restart'));
  document.getElementById('insp-close-btn')?.addEventListener('click', () => el.inspectorDialog.close());
}

function renderAuditDialog() {
  const logs = appState.data?.auditLog || [];
  if (logs.length === 0) {
    el.auditBody.innerHTML = `<p style="font-size:0.86rem;color:var(--ink-2);">${esc(t('inspNoAudit'))}</p>`;
    return;
  }
  el.auditBody.innerHTML = logs
    .map(
      (entry) => `
      <div class="audit-row">
        <div>
          <div style="font-weight:600;">${esc(entry.name || entry.itemId)} · <span style="color:var(--accent);">${esc(entry.action)}</span></div>
          <div style="font-size:0.78rem;color:var(--ink-2);margin-top:2px;">${esc(maskText(entry.message || ''))}</div>
        </div>
        <div style="text-align:right;flex:none;">
          <span class="badge ${entry.ok ? 'badge-running' : 'badge-warning'}">${entry.ok ? 'OK' : 'BLOCKED'}</span>
          <div class="num" style="font-size:0.74rem;color:var(--ink-3);margin-top:4px;">${esc(new Date(entry.at).toLocaleTimeString())}</div>
        </div>
      </div>
    `,
    )
    .join('');
}

// === Label Helpers ===

function statusLabel(status) {
  const map = { running: 'statusRunning', standby: 'statusStandby', scheduled: 'statusScheduled', stopped: 'statusStopped', disabled: 'statusDisabled' };
  return t(map[status] || status);
}

function sourceTypeLabel(src) {
  const map = { task: 'srcTask', startup: 'srcStartup', service: 'srcService', wsl: 'srcWsl', listener: 'srcListener' };
  return t(map[src] || src);
}

function categoryLabel(catId) {
  const found = appState.data?.categories?.find((c) => c.id === catId);
  if (!found) return catId;
  return appState.lang === 'en' ? found.labelEn : found.labelKo;
}

function actionDisplayLabel(act) {
  const map = {
    unload: 'actionUnload',
    enable: 'actionEnable',
    disable: 'actionDisable',
    start: 'actionStart',
    stop: 'actionStop',
    restart: 'actionRestart',
    sleep: 'actionSleep',
    wake: 'actionWake',
    shutdown: 'actionShutdown',
  };
  return t(map[act] || act);
}

// === Event Wiring ===

function bindEvents() {
  wireDialogLightDismiss(el.inspectorDialog);
  wireDialogLightDismiss(el.customModeDialog);
  wireDialogLightDismiss(el.auditDialog);

  // View tabs keyboard navigation + hidden="until-found" find-in-page sync
  el.viewTablist.querySelectorAll('.view-tab').forEach((tab) => {
    tab.addEventListener('click', () => setActiveView(tab.dataset.view));
    tab.addEventListener('keydown', (e) => {
      const tabs = [...el.viewTablist.querySelectorAll('.view-tab')];
      const idx = tabs.indexOf(tab);
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        setActiveView(tabs[nextIdx].dataset.view, { focusTab: true });
      }
    });
  });

  for (const v of VALID_VIEWS) {
    document.getElementById(`panel-${v}`)?.addEventListener('beforematch', () => {
      setActiveView(v, { updateHash: false });
    });
  }

  el.btnRestoreAlerts.addEventListener('click', () => {
    appState.showDismissedAlerts = !appState.showDismissedAlerts;
    renderAlertCenter();
  });

  el.btnTestNotify.addEventListener('click', async () => {
    try {
      const { data } = await apiFetch('/api/notify/test', { method: 'POST', body: '{}' });
      if (data.sent) toast.push({ text: t('toastTestNotifyOk'), tone: 'ok' });
      else toast.push({ text: t('toastTestNotifyFail', { err: data.reason || 'blocked' }), tone: 'warn' });
    } catch (err) {
      toast.push({ text: err.message, tone: 'err' });
    }
  });

  el.portScopeFilter.addEventListener('change', () => {
    appState.portScopeFilter = el.portScopeFilter.value;
    renderNetworkWatchdogView();
  });

  el.btnTheme.addEventListener('click', () => {
    applyTheme(appState.theme === 'dark' ? 'light' : 'dark', { suppressTransitions: true });
  });

  el.btnLang.addEventListener('click', () => {
    appState.lang = appState.lang === 'ko' ? 'en' : 'ko';
    localStorage.setItem('dockshift-lang', appState.lang);
    renderAll();
  });

  el.btnPrivacy.addEventListener('click', () => {
    appState.privacyMask = !appState.privacyMask;
    el.btnPrivacy.setAttribute('aria-pressed', appState.privacyMask ? 'true' : 'false');
    renderAll();
  });

  el.btnAudit.addEventListener('click', () => {
    renderAuditDialog();
    el.auditDialog.showModal();
  });

  el.btnRefresh.addEventListener('click', async () => {
    el.btnRefresh.disabled = true;
    try {
      await fetchState(true);
      toast.push({ text: t('toastRefreshed'), tone: 'ok', duration: 2800 });
    } catch (err) {
      toast.push({ text: err.message, tone: 'err' });
    } finally {
      el.btnRefresh.disabled = false;
    }
  });

  el.btnQuickBattery.addEventListener('click', async () => {
    appState.selectedModeId = 'on-the-go';
    appState.uncheckedPlanIds.clear();
    setActiveView('overview');
    await fetchModePlan('on-the-go');
    renderAll();
  });

  el.btnApplyMode.addEventListener('click', applySelectedMode);

  el.adSwWrap.addEventListener('pointerdown', () => el.adSwWrap.classList.add('is-press'));
  const releaseAdSw = () => el.adSwWrap.classList.remove('is-press');
  el.adSwWrap.addEventListener('pointerup', releaseAdSw);
  el.adSwWrap.addEventListener('pointercancel', releaseAdSw);
  el.adSwWrap.addEventListener('pointerleave', releaseAdSw);

  el.adEnabled.addEventListener('change', () => {
    const enabled = el.adEnabled.checked;
    const min = Math.round(Number(el.adDelay.value || 300) / 60);
    saveAutoDockPatch({ enabled }, enabled ? t('adSavedOn', { min }) : t('adSavedOff'));
  });

  el.adDelay.addEventListener('change', () => {
    const delaySeconds = Number(el.adDelay.value || 300);
    saveAutoDockPatch(
      { delaySeconds },
      el.adEnabled.checked ? t('adSavedOn', { min: Math.round(delaySeconds / 60) }) : t('adSavedOff'),
    );
  });

  el.btnBindHdmi.addEventListener('click', () => {
    const action = el.btnBindHdmi.dataset.action;
    if (action === 'clear') saveAutoDockPatch({ displayFilter: '' }, t('adFilterUpdated'));
    else if (el.btnBindHdmi.dataset.token) saveAutoDockPatch({ displayFilter: el.btnBindHdmi.dataset.token }, t('adFilterUpdated'));
  });

  el.btnDeleteMode.addEventListener('click', async () => {
    try {
      const { data } = await apiFetch('/api/profiles/custom', {
        method: 'DELETE',
        body: JSON.stringify({ modeId: appState.selectedModeId }),
      });
      appState.data.profiles = data.profiles;
      appState.selectedModeId = data.profiles.activeMode || 'home-server';
      await fetchModePlan(appState.selectedModeId);
      renderAll();
      toast.push({ text: t('toastModeDeleted'), tone: 'ok' });
    } catch (err) {
      toast.push({ text: err.message, tone: 'err' });
    }
  });

  el.btnNewMode.addEventListener('click', () => {
    el.cmName.value = '';
    el.cmName.removeAttribute('aria-invalid');
    el.cmDesc.value = '';
    el.cmSnapshot.checked = true;
    el.customModeDialog.showModal();
    el.cmName.focus();
  });

  // IME-safe Enter guard
  [el.cmName, el.cmDesc].forEach((input) => {
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        el.customModeForm.requestSubmit();
      }
    });
  });

  el.cmName.addEventListener('input', () => {
    if (el.cmName.value.trim()) el.cmName.removeAttribute('aria-invalid');
  });

  el.customModeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = el.cmName.value.trim();
    if (!name) {
      el.cmName.setAttribute('aria-invalid', 'true');
      toast.push({ text: t('toastNameRequired'), tone: 'warn' });
      el.cmName.focus();
      return;
    }
    el.cmName.removeAttribute('aria-invalid');
    const desc = el.cmDesc.value.trim();
    const overrides = {};
    if (el.cmSnapshot.checked && appState.data?.items) {
      for (const it of appState.data.items) {
        if (!it.protected) overrides[it.id] = Boolean(it.isActive);
      }
    }
    try {
      const { data } = await apiFetch('/api/profiles/custom', {
        method: 'POST',
        body: JSON.stringify({ nameKo: name, nameEn: name, descKo: desc, descEn: desc, overrides }),
      });
      appState.data.profiles = data.profiles;
      appState.selectedModeId = data.mode.id;
      el.customModeDialog.close();
      await fetchModePlan(appState.selectedModeId);
      renderAll();
      toast.push({ text: t('toastModeSaved', { name }), tone: 'ok' });
    } catch (err) {
      toast.push({ text: err.message, tone: 'err' });
    }
  });

  el.searchInput.addEventListener('input', () => {
    appState.searchQuery = el.searchInput.value;
    renderServiceDeck();
  });
  el.searchInput.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      el.searchInput.value = '';
      appState.searchQuery = '';
      renderServiceDeck();
    }
  });

  el.statusFilter.addEventListener('change', () => {
    appState.statusFilter = el.statusFilter.value;
    renderServiceDeck();
  });

  el.sortSelect.addEventListener('change', () => {
    appState.sortBy = el.sortSelect.value;
    renderServiceDeck();
  });

  window.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const tag = document.activeElement?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        event.preventDefault();
        setActiveView('services');
        el.searchInput.focus();
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !appState.sseConnected) {
      connectSse();
    }
  });
}

// === Boot ===

applyTheme(appState.theme, { suppressTransitions: false });
bindEvents();
setActiveView(appState.activeView, { updateHash: false });
fetchState(false)
  .then(() => connectSse())
  .catch((err) => {
    toast.push({ text: err.message, tone: 'err', duration: 8000 });
  });

// Auto-Dock sensor countdown poll (lightweight <1ms)
setInterval(async () => {
  if (document.visibilityState !== 'visible' || !appState.data) return;
  try {
    const { data } = await apiFetch('/api/autodock');
    if (data.autoDock) {
      const prevTriggered = appState.data.autoDock?.lastTriggeredAt;
      appState.data.autoDock = data.autoDock;
      renderAutoDockBar();
      if (data.autoDock.lastTriggeredAt && data.autoDock.lastTriggeredAt !== prevTriggered) {
        await fetchState(false);
      }
    }
  } catch {
    // ignore
  }
}, 5000);

// Gentle fallback inventory refresh every 30s (faster updates arrive via SSE)
setInterval(() => {
  if (
    document.visibilityState === 'visible' &&
    !el.inspectorDialog.open &&
    !el.customModeDialog.open &&
    !el.auditDialog.open &&
    !appState.applyingMode &&
    appState.pendingItemIds.size === 0
  ) {
    fetchState(false).catch(() => {});
  }
}, 30000);
