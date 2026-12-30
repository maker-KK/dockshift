import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ALERT_THRESHOLDS } from './alerts.mjs';

/**
 * Built-in hybrid laptop/home-server mode presets + custom user profile store
 * + Auto-Dock, Watchdog, Desktop Notification & Alert Threshold settings.
 * Stored strictly in ~/.dockshift/profiles.json, never inside the git repository.
 */

export const BUILTIN_MODES = [
  {
    id: 'home-server',
    builtin: true,
    icon: 'server',
    nameKo: '홈서버 모드',
    nameEn: 'Home Server',
    descKo: '도킹 · AC 전원 환경. 로컬 AI 엔진, 원격 브릿지, WSL, 절전 방지를 모두 켭니다.',
    descEn: 'Docked AC power. Enables local AI servers, remote bridges, WSL, and keep-awake.',
    overrides: {},
  },
  {
    id: 'focus',
    builtin: true,
    icon: 'focus',
    nameKo: '작업 집중',
    nameEn: 'Focus Work',
    descKo: '핵심 개발 도구·필수 유틸만 유지하고 무거운 LLM 상주, 메신저·오버레이 잡음을 줄입니다.',
    descEn: 'Keeps core dev utilities while unloading heavy LLMs and quieting noisy tray apps.',
    overrides: {},
  },
  {
    id: 'on-the-go',
    builtin: true,
    icon: 'battery',
    nameKo: '외출 · 배터리',
    nameEn: 'On-the-Go',
    descKo: '휴대용 랩탑 모드. 로컬 AI·WSL·원격 허브·절전 방지를 꺼서 배터리와 RAM을 극대화합니다.',
    descEn: 'Untethered laptop mode. Stops local AI, WSL, hubs, and keep-awake for maximum battery.',
    overrides: {},
  },
];

export const DEFAULT_AUTODOCK = {
  enabled: false,
  requireAc: true,
  requireHdmi: true,
  displayFilter: '',
  delaySeconds: 300,
  requireIdle: true,
  targetMode: 'home-server',
};

export const DEFAULT_WATCHDOG = {
  autoHealEnabled: false,
  watchedItemIds: [],
  desktopNotifyEnabled: false,
  notifyMinSeverity: 'critical',
  maxRestartsPerWindow: 3,
  windowMs: 900000,
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_CUSTOM_MODES = 20;
const MAX_OVERRIDES_PER_MODE = 500;
const MAX_ITEM_ID_LEN = 200;

function isSafeKey(k) {
  return typeof k === 'string' && k.trim().length > 0 && k.length <= MAX_ITEM_ID_LEN && !FORBIDDEN_KEYS.has(k);
}

function sanitizeOverrides(rawOverrides) {
  const clean = Object.create(null);
  if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
    return {};
  }
  let count = 0;
  for (const [k, v] of Object.entries(rawOverrides)) {
    if (!isSafeKey(k) || typeof v !== 'boolean') continue;
    clean[k] = v;
    count++;
    if (count >= MAX_OVERRIDES_PER_MODE) break;
  }
  return { ...clean };
}

function sanitizeThresholds(rawThresholds) {
  const base = structuredClone(DEFAULT_ALERT_THRESHOLDS);
  if (!rawThresholds || typeof rawThresholds !== 'object' || Array.isArray(rawThresholds)) return base;
  for (const key of Object.keys(base)) {
    if (!Object.prototype.hasOwnProperty.call(rawThresholds, key)) continue;
    const val = Number(rawThresholds[key]);
    if (Number.isFinite(val) && val > 0 && val <= 100000) {
      base[key] = val;
    }
  }
  return base;
}

export function defaultProfileStorePath() {
  return path.join(os.homedir(), '.dockshift', 'profiles.json');
}

export class ProfileStore {
  constructor(filePath = defaultProfileStorePath(), { persist = true } = {}) {
    this.filePath = filePath;
    this.persist = persist;
    this.state = {
      activeMode: 'home-server',
      autoSuggestBattery: true,
      autoDock: structuredClone(DEFAULT_AUTODOCK),
      watchdog: structuredClone(DEFAULT_WATCHDOG),
      alertThresholds: structuredClone(DEFAULT_ALERT_THRESHOLDS),
      dismissedAlertIds: [],
      userPausedIds: [],
      modes: structuredClone(BUILTIN_MODES),
    };
    if (this.persist) {
      this._load();
    }
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (typeof raw.activeMode === 'string') {
          this.state.activeMode = raw.activeMode;
        }
        if (typeof raw.autoSuggestBattery === 'boolean') {
          this.state.autoSuggestBattery = raw.autoSuggestBattery;
        }
        if (raw.autoDock && typeof raw.autoDock === 'object') {
          this.state.autoDock = {
            ...structuredClone(DEFAULT_AUTODOCK),
            enabled: Boolean(raw.autoDock.enabled),
            requireAc: raw.autoDock.requireAc !== false,
            requireHdmi: raw.autoDock.requireHdmi !== false,
            displayFilter: String(raw.autoDock.displayFilter || '').slice(0, 80),
            delaySeconds: Math.min(3600, Math.max(10, Number(raw.autoDock.delaySeconds || 300))),
            requireIdle: raw.autoDock.requireIdle !== false,
            targetMode: typeof raw.autoDock.targetMode === 'string' ? raw.autoDock.targetMode : 'home-server',
          };
        }
        if (raw.watchdog && typeof raw.watchdog === 'object') {
          this.state.watchdog = {
            ...structuredClone(DEFAULT_WATCHDOG),
            autoHealEnabled: Boolean(raw.watchdog.autoHealEnabled),
            watchedItemIds: Array.isArray(raw.watchdog.watchedItemIds)
              ? [...new Set(raw.watchdog.watchedItemIds.filter((id) => isSafeKey(id)).slice(0, 60))]
              : [],
            desktopNotifyEnabled: Boolean(raw.watchdog.desktopNotifyEnabled),
            notifyMinSeverity: ['info', 'warning', 'critical'].includes(raw.watchdog.notifyMinSeverity)
              ? raw.watchdog.notifyMinSeverity
              : 'critical',
            maxRestartsPerWindow: Math.min(10, Math.max(1, Number(raw.watchdog.maxRestartsPerWindow || 3))),
            windowMs: Math.min(3600000, Math.max(60000, Number(raw.watchdog.windowMs || 900000))),
          };
        }
        if (raw.alertThresholds && typeof raw.alertThresholds === 'object') {
          this.state.alertThresholds = sanitizeThresholds(raw.alertThresholds);
        }
        if (Array.isArray(raw.dismissedAlertIds)) {
          this.state.dismissedAlertIds = [...new Set(raw.dismissedAlertIds.filter((id) => isSafeKey(id)))].slice(-100);
        }
        if (Array.isArray(raw.userPausedIds)) {
          this.state.userPausedIds = [...new Set(raw.userPausedIds.filter((id) => isSafeKey(id)))].slice(-200);
        }
        if (Array.isArray(raw.modes)) {
          const byId = new Map(BUILTIN_MODES.map((m) => [m.id, structuredClone(m)]));
          let customCount = 0;
          for (const saved of raw.modes) {
            if (!saved || !isSafeKey(saved.id)) continue;
            if (byId.has(saved.id)) {
              const base = byId.get(saved.id);
              base.overrides = sanitizeOverrides(saved.overrides);
            } else if (customCount < MAX_CUSTOM_MODES) {
              customCount++;
              byId.set(saved.id, {
                id: saved.id,
                builtin: false,
                icon: typeof saved.icon === 'string' ? saved.icon.slice(0, 24) : 'spark',
                nameKo: String(saved.nameKo || saved.nameEn || saved.id).slice(0, 40),
                nameEn: String(saved.nameEn || saved.nameKo || saved.id).slice(0, 40),
                descKo: String(saved.descKo || '').slice(0, 140),
                descEn: String(saved.descEn || '').slice(0, 140),
                overrides: sanitizeOverrides(saved.overrides),
              });
            }
          }
          this.state.modes = [...byId.values()];
        }
      }
    } catch {
      // Fallback cleanly to defaults if user profile JSON is corrupted
    }
  }

  _save() {
    if (!this.persist) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  getAll() {
    return structuredClone(this.state);
  }

  getMode(modeId) {
    return this.state.modes.find((m) => m.id === modeId) || null;
  }

  getAutoDockConfig() {
    return structuredClone(this.state.autoDock || DEFAULT_AUTODOCK);
  }

  getWatchdogConfig() {
    return structuredClone(this.state.watchdog || DEFAULT_WATCHDOG);
  }

  getAlertThresholds() {
    return structuredClone(this.state.alertThresholds || DEFAULT_ALERT_THRESHOLDS);
  }

  getDismissedAlertIds() {
    return [...(this.state.dismissedAlertIds || [])];
  }

  getUserPausedIds() {
    return [...(this.state.userPausedIds || [])];
  }

  setUserPaused(itemId, paused) {
    if (!isSafeKey(itemId)) return this.getUserPausedIds();
    const set = new Set(this.state.userPausedIds || []);
    if (paused) set.add(itemId);
    else set.delete(itemId);
    this.state.userPausedIds = [...set].slice(-200);
    this._save();
    return this.getUserPausedIds();
  }

  dismissAlert(alertId) {
    if (typeof alertId !== 'string' || !alertId.trim()) {
      throw Object.assign(new Error('Invalid alertId'), { status: 400 });
    }
    const set = new Set(this.state.dismissedAlertIds || []);
    set.add(alertId.trim().slice(0, 160));
    this.state.dismissedAlertIds = [...set].slice(-100);
    this._save();
    return this.getDismissedAlertIds();
  }

  clearDismissedAlerts() {
    this.state.dismissedAlertIds = [];
    this._save();
    return [];
  }

  updateWatchdogConfig(patch = {}) {
    const cur = this.getWatchdogConfig();
    const next = { ...cur };
    if (typeof patch.autoHealEnabled === 'boolean') next.autoHealEnabled = patch.autoHealEnabled;
    if (typeof patch.desktopNotifyEnabled === 'boolean') next.desktopNotifyEnabled = patch.desktopNotifyEnabled;
    if (typeof patch.notifyMinSeverity === 'string') {
      if (!['info', 'warning', 'critical'].includes(patch.notifyMinSeverity)) {
        throw Object.assign(new Error('Invalid notifyMinSeverity'), { status: 400 });
      }
      next.notifyMinSeverity = patch.notifyMinSeverity;
    }
    if (Array.isArray(patch.watchedItemIds)) {
      next.watchedItemIds = [...new Set(patch.watchedItemIds.filter((id) => isSafeKey(id)).slice(0, 60))];
    }
    if (patch.toggleItemId !== undefined) {
      if (!isSafeKey(patch.toggleItemId)) {
        throw Object.assign(new Error('Invalid toggleItemId'), { status: 400 });
      }
      const set = new Set(next.watchedItemIds);
      if (patch.watched === false) set.delete(patch.toggleItemId);
      else if (patch.watched === true) set.add(patch.toggleItemId);
      else if (set.has(patch.toggleItemId)) set.delete(patch.toggleItemId);
      else set.add(patch.toggleItemId);
      next.watchedItemIds = [...set].slice(0, 60);
    }
    if (patch.maxRestartsPerWindow !== undefined) {
      const n = Number(patch.maxRestartsPerWindow);
      if (!Number.isFinite(n) || n < 1 || n > 10) {
        throw Object.assign(new Error('maxRestartsPerWindow must be between 1 and 10'), { status: 400 });
      }
      next.maxRestartsPerWindow = Math.round(n);
    }
    this.state.watchdog = next;
    this._save();
    return this.getWatchdogConfig();
  }

  updateAutoDockConfig(patch = {}) {
    const cur = this.getAutoDockConfig();
    const next = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.requireAc === 'boolean') next.requireAc = patch.requireAc;
    if (typeof patch.requireHdmi === 'boolean') next.requireHdmi = patch.requireHdmi;
    if (typeof patch.requireIdle === 'boolean') next.requireIdle = patch.requireIdle;
    if (typeof patch.displayFilter === 'string') next.displayFilter = patch.displayFilter.trim().slice(0, 80);
    if (patch.delaySeconds !== undefined) {
      const secs = Number(patch.delaySeconds);
      if (!Number.isFinite(secs) || secs < 10 || secs > 3600) {
        throw Object.assign(new Error('delaySeconds must be between 10 and 3600'), { status: 400 });
      }
      next.delaySeconds = Math.round(secs);
    }
    if (typeof patch.targetMode === 'string') {
      if (!this.getMode(patch.targetMode)) {
        throw Object.assign(new Error(`Unknown targetMode: ${patch.targetMode}`), { status: 404 });
      }
      next.targetMode = patch.targetMode;
    }
    this.state.autoDock = next;
    this._save();
    return this.getAutoDockConfig();
  }

  setActiveMode(modeId) {
    if (!this.getMode(modeId)) {
      throw Object.assign(new Error(`Unknown mode: ${modeId}`), { status: 404 });
    }
    this.state.activeMode = modeId;
    this._save();
    return this.getAll();
  }

  setItemOverride(modeId, itemId, desiredEnabled) {
    const mode = this.getMode(modeId);
    if (!mode) {
      throw Object.assign(new Error(`Unknown mode: ${modeId}`), { status: 404 });
    }
    if (!isSafeKey(itemId)) {
      throw Object.assign(new Error('Invalid itemId'), { status: 400 });
    }
    if (desiredEnabled === null) {
      delete mode.overrides[itemId];
    } else {
      if (!Object.prototype.hasOwnProperty.call(mode.overrides, itemId) && Object.keys(mode.overrides).length >= MAX_OVERRIDES_PER_MODE) {
        throw Object.assign(new Error(`Override limit exceeded (${MAX_OVERRIDES_PER_MODE})`), { status: 400 });
      }
      mode.overrides[itemId] = Boolean(desiredEnabled);
    }
    this._save();
    return this.getAll();
  }

  saveCustomMode({ id, nameKo, nameEn, descKo, descEn, overrides = {} }) {
    const cleanOverrides = sanitizeOverrides(overrides);
    const slug =
      (id && isSafeKey(id) && /^[a-z0-9-]{2,32}$/.test(id) ? id : null) ||
      `custom-${Date.now().toString(36)}`;
    const existing = this.getMode(slug);
    if (existing && existing.builtin) {
      existing.overrides = sanitizeOverrides({ ...existing.overrides, ...cleanOverrides });
    } else if (existing) {
      existing.nameKo = String(nameKo || existing.nameKo).slice(0, 40);
      existing.nameEn = String(nameEn || existing.nameEn).slice(0, 40);
      existing.descKo = String(descKo ?? existing.descKo).slice(0, 140);
      existing.descEn = String(descEn ?? existing.descEn).slice(0, 140);
      existing.overrides = cleanOverrides;
    } else {
      const customCount = this.state.modes.filter((m) => !m.builtin).length;
      if (customCount >= MAX_CUSTOM_MODES) {
        throw Object.assign(new Error(`Custom mode limit exceeded (${MAX_CUSTOM_MODES})`), { status: 400 });
      }
      this.state.modes.push({
        id: slug,
        builtin: false,
        icon: 'spark',
        nameKo: String(nameKo || nameEn || '커스텀 모드').slice(0, 40),
        nameEn: String(nameEn || nameKo || 'Custom Mode').slice(0, 40),
        descKo: String(descKo || '사용자 지정 백그라운드 서비스 프리셋').slice(0, 140),
        descEn: String(descEn || 'Custom background service preset').slice(0, 140),
        overrides: cleanOverrides,
      });
    }
    this._save();
    return this.getMode(slug);
  }

  deleteCustomMode(modeId) {
    const mode = this.getMode(modeId);
    if (!mode) {
      throw Object.assign(new Error(`Unknown mode: ${modeId}`), { status: 404 });
    }
    if (mode.builtin) {
      throw Object.assign(new Error('Built-in modes cannot be deleted'), { status: 400 });
    }
    this.state.modes = this.state.modes.filter((m) => m.id !== modeId);
    if (this.state.activeMode === modeId) {
      this.state.activeMode = 'home-server';
    }
    if (this.state.autoDock?.targetMode === modeId) {
      this.state.autoDock.targetMode = 'home-server';
    }
    this._save();
    return this.getAll();
  }

  computeModePlan(modeId, items) {
    const mode = this.getMode(modeId);
    if (!mode) {
      throw Object.assign(new Error(`Unknown mode: ${modeId}`), { status: 404 });
    }

    const actions = [];
    let estRamSavedMb = 0;
    let estVramSavedMb = 0;

    for (const item of items) {
      if (item.protected) continue;

      const hasOverride = Object.prototype.hasOwnProperty.call(mode.overrides, item.id);
      const desired = hasOverride
        ? Boolean(mode.overrides[item.id])
        : Boolean(item.recommendedModes?.[modeId] ?? true);

      let currentlyActive = item.isActive;
      if (!desired && item.isActive) {
        if (item.supportsUnload && !item.modelLoaded) currentlyActive = false;
        if (item.supportsSleepWake && item.gatewayState === 'sleeping') currentlyActive = false;
      }
      if (desired === currentlyActive) continue;

      let actionType = desired ? 'enable' : 'disable';
      if (!desired && item.supportsUnload && item.vramMb > 0) {
        actionType = 'unload';
      } else if (!desired && item.supportsSleepWake && item.gatewayState === 'running') {
        actionType = 'sleep';
      } else if (item.sourceType === 'wsl') {
        actionType = desired ? 'start' : 'shutdown';
      } else if (item.sourceType === 'listener' || item.sourceType === 'service') {
        actionType = desired ? 'start' : 'stop';
      }

      if (!desired) {
        estRamSavedMb += Number(item.ramMb || 0);
        estVramSavedMb += Number(item.vramMb || 0);
      }

      actions.push({
        itemId: item.id,
        name: item.displayName || item.name,
        category: item.category,
        sourceType: item.sourceType,
        currentActive: currentlyActive,
        desiredActive: desired,
        actionType,
        requiresAdmin: Boolean(item.requiresAdmin && actionType !== 'unload' && actionType !== 'sleep'),
        ramMb: Number(item.ramMb || 0),
        vramMb: Number(item.vramMb || 0),
      });
    }

    return {
      modeId,
      modeNameKo: mode.nameKo,
      modeNameEn: mode.nameEn,
      totalChanges: actions.length,
      toStopCount: actions.filter((a) => !a.desiredActive).length,
      toStartCount: actions.filter((a) => a.desiredActive).length,
      adminRequiredCount: actions.filter((a) => a.requiresAdmin).length,
      estRamSavedMb: Math.round(estRamSavedMb),
      estVramSavedMb: Math.round(estVramSavedMb),
      actions,
    };
  }
}
