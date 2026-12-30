import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { encodePowerShell } from './windows-probe.mjs';

const execFileAsync = promisify(execFile);

function cleanForXml(str, maxLen) {
  // Strip ASCII control chars and avoid splitting UTF-16 surrogate pairs when truncating
  const cleaned = String(str ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const codePoints = Array.from(cleaned);
  return codePoints
    .slice(0, maxLen)
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export class DesktopNotifier {
  constructor({ demo = false, cooldownMs = 10 * 60 * 1000, sendFn = null, nowFn = () => Date.now() } = {}) {
    this.demo = Boolean(demo);
    this.cooldownMs = cooldownMs;
    this.sendFn = sendFn;
    this.nowFn = nowFn;
    this._lastSent = new Map();
    this.history = [];
  }

  _pruneCooldowns(now) {
    if (this._lastSent.size <= 200) return;
    for (const [k, ts] of this._lastSent.entries()) {
      if (now - ts > this.cooldownMs * 2) this._lastSent.delete(k);
    }
  }

  async notify({ key = 'general', title = 'DockShift', body = '', force = false } = {}) {
    const now = this.nowFn();
    this._pruneCooldowns(now);
    if (!force && this._lastSent.has(key)) {
      if (now - this._lastSent.get(key) < this.cooldownMs) {
        return { sent: false, reason: 'cooldown' };
      }
    }
    this._lastSent.set(key, now);

    const record = { at: new Date(now).toISOString(), key, title, body };
    this.history.unshift(record);
    if (this.history.length > 50) this.history.length = 50;

    if (this.sendFn) {
      await this.sendFn(record);
      return { sent: true, mode: 'custom' };
    }
    if (this.demo || process.platform !== 'win32') {
      return { sent: true, mode: 'demo-noop' };
    }

    // Encode full XML as UTF-8 Base64 so neither ASCII nor Unicode smart quotes can escape PS strings
    const xmlTitle = cleanForXml(title, 80);
    const xmlBody = cleanForXml(body, 220);
    const xmlRaw = `<toast><visual><binding template="ToastText02"><text id="1">${xmlTitle}</text><text id="2">${xmlBody}</text></binding></visual></toast>`;
    const xmlB64 = Buffer.from(xmlRaw, 'utf8').toString('base64');

    const psScript = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xmlStr = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${xmlB64}'))
$doc = New-Object Windows.Data.Xml.Dom.XmlDocument
$doc.LoadXml($xmlStr)
$toast = New-Object Windows.UI.Notifications.ToastNotification $doc
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
`;
    const encoded = encodePowerShell(psScript);
    try {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { timeout: 8000, windowsHide: true },
      );
      return { sent: true, mode: 'winrt-toast' };
    } catch (err) {
      return { sent: false, reason: err.message || 'toast_error' };
    }
  }
}

const BACKOFF_MS = [30_000, 60_000, 180_000];
const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 };

export class ServiceWatchdog {
  constructor({ profileStore, control, notifier, nowFn = () => Date.now() }) {
    this.profileStore = profileStore;
    this.control = control;
    this.notifier = notifier;
    this.nowFn = nowFn;

    this._prevStatus = new Map();
    this._pendingRetry = new Set();
    this._restartLog = new Map();
    this._lastAttemptAt = new Map();
    this._events = [];
  }

  markUserPaused(itemId) {
    this.profileStore.setUserPaused(itemId, true);
  }

  markUserResumed(itemId) {
    this.profileStore.setUserPaused(itemId, false);
  }

  getEvents() {
    return [...this._events];
  }

  _recordEvent(entry) {
    this._events.unshift({ at: new Date(this.nowFn()).toISOString(), ...entry });
    if (this._events.length > 50) this._events.length = 50;
  }

  async evaluate({ items = [], alerts = [] } = {}) {
    const cfg = this.profileStore.getWatchdogConfig();
    const now = this.nowFn();
    const windowMs = Number(cfg.windowMs || 15 * 60 * 1000);
    const maxRestarts = Number(cfg.maxRestartsPerWindow || 3);
    const watched = new Set(Array.isArray(cfg.watchedItemIds) ? cfg.watchedItemIds : []);
    const paused = new Set(this.profileStore.getUserPausedIds());
    const liveIds = new Set(items.map((i) => i.id));
    const actions = [];

    // Prune vanished items from tracking maps
    if (this._prevStatus.size > 200) {
      for (const k of this._prevStatus.keys()) {
        if (!liveIds.has(k)) this._prevStatus.delete(k);
      }
    }

    // 1. Auto-heal opted-in watched services that dropped unexpectedly
    for (const it of items) {
      const prev = this._prevStatus.get(it.id);
      const cur = it.status;
      this._prevStatus.set(it.id, cur);

      if (!cfg.autoHealEnabled || !watched.has(it.id)) continue;
      if (it.protected || paused.has(it.id)) {
        this._pendingRetry.delete(it.id);
        continue;
      }
      if (cur === 'running' || cur === 'standby' || cur === 'disabled') {
        this._pendingRetry.delete(it.id);
        continue;
      }

      const dropped = prev === 'running' && (cur === 'stopped' || it.health === 'error');
      const alreadyCrashed = prev === undefined && cur === 'stopped' && it.health === 'error';
      const retrying = this._pendingRetry.has(it.id) && (cur === 'stopped' || it.health === 'error');
      if (!dropped && !alreadyCrashed && !retrying) continue;

      const hist = (this._restartLog.get(it.id) || []).filter((ts) => now - ts <= windowMs);
      if (hist.length >= maxRestarts) {
        this._pendingRetry.delete(it.id);
        this._restartLog.set(it.id, hist);
        this._recordEvent({
          itemId: it.id,
          name: it.displayName || it.name,
          action: 'circuit-open',
          ok: false,
          message: `Max ${maxRestarts} restarts reached in window`,
        });
        if (cfg.desktopNotifyEnabled) {
          await this.notifier.notify({
            key: `watchdog-cap:${it.id}`,
            title: 'DockShift Watchdog Paused',
            body: `${it.displayName || it.name}: reached ${maxRestarts} restarts in window`,
          });
        }
        actions.push({ itemId: it.id, action: 'circuit-open', ok: false });
        continue;
      }

      const lastTry = this._lastAttemptAt.get(it.id) || 0;
      const requiredBackoff = hist.length > 0 ? BACKOFF_MS[Math.min(hist.length - 1, BACKOFF_MS.length - 1)] : 0;
      if (lastTry > 0 && now - lastTry < requiredBackoff) {
        this._pendingRetry.add(it.id);
        continue;
      }

      this._pendingRetry.delete(it.id);
      this._lastAttemptAt.set(it.id, now);
      hist.push(now);
      this._restartLog.set(it.id, hist);

      let res;
      try {
        res = await this.control.executeAction(it, 'start');
      } catch (err) {
        res = { ok: false, message: err.message || 'Watchdog restart threw error' };
      }

      this._recordEvent({
        itemId: it.id,
        name: it.displayName || it.name,
        action: 'auto-restart',
        ok: Boolean(res?.ok),
        message: res?.message || 'Watchdog restart attempt',
      });
      actions.push({ itemId: it.id, action: 'auto-restart', ok: Boolean(res?.ok) });

      if (cfg.desktopNotifyEnabled) {
        await this.notifier.notify({
          key: `watchdog-restart:${it.id}`,
          title: res?.ok ? 'DockShift Auto-Heal OK' : 'DockShift Auto-Heal Failed',
          body: `${it.displayName || it.name} (${hist.length}/${maxRestarts})`,
        });
      }
    }

    // 2. Desktop notifications for active alerts meeting minSeverity
    if (cfg.desktopNotifyEnabled && Array.isArray(alerts)) {
      const minRank = SEVERITY_RANK[cfg.notifyMinSeverity || 'critical'] ?? 2;
      for (const al of alerts) {
        if (al.dismissed) continue;
        const rank = SEVERITY_RANK[al.severity] ?? 0;
        if (rank >= minRank) {
          await this.notifier.notify({
            key: `alert:${al.id}`,
            title: `DockShift · ${al.titleKo}`,
            body: al.detailKo,
          });
        }
      }
    }

    return actions;
  }
}
