/**
 * Pure anomaly detection & alerting engine for DockShift v2.0.
 * Zero side effects — produces severity-sorted bilingual alerts for UI & Watchdog.
 */

export const DEFAULT_ALERT_THRESHOLDS = {
  diskWarnPct: 85,
  diskCritPct: 90,
  ramWarnPct: 82,
  ramCritPct: 90,
  commitWarnPct: 85,
  vramWarnPct: 88,
  gpuTempWarnC: 75,
  gpuTempCritC: 82,
  ramSpikeDeltaPct: 10,
};

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

export function evaluateAlerts({
  system = null,
  items = [],
  network = null,
  telemetryHistory = [],
  dismissedIds = [],
  thresholds = DEFAULT_ALERT_THRESHOLDS,
  now = new Date().toISOString(),
} = {}) {
  const th = { ...DEFAULT_ALERT_THRESHOLDS, ...(thresholds || {}) };
  const dismissed = new Set(Array.isArray(dismissedIds) ? dismissedIds : []);
  const alerts = [];

  const push = (alert) => {
    alerts.push({
      detectedAt: now,
      dismissed: dismissed.has(alert.id),
      ...alert,
    });
  };

  if (system) {
    // 1. System disk usage
    if (system.diskTotalGb > 0) {
      const diskPct = Math.round((system.diskUsedGb / system.diskTotalGb) * 1000) / 10;
      if (diskPct >= th.diskCritPct) {
        push({
          id: 'disk_high:critical',
          code: 'disk_high',
          severity: 'critical',
          titleKo: `시스템 디스크 위험 (${diskPct}%)`,
          titleEn: `System Disk Critical (${diskPct}%)`,
          detailKo: `C: 드라이브 ${system.diskUsedGb} / ${system.diskTotalGb} GB 사용 중입니다. 임시 파일·캐시 정리를 권장합니다.`,
          detailEn: `Drive C: is at ${system.diskUsedGb} / ${system.diskTotalGb} GB. Free up disk space soon.`,
          metric: 'diskPct',
          value: diskPct,
          targetTab: 'overview',
        });
      } else if (diskPct >= th.diskWarnPct) {
        push({
          id: 'disk_high:warning',
          code: 'disk_high',
          severity: 'warning',
          titleKo: `시스템 디스크 부족 주의 (${diskPct}%)`,
          titleEn: `System Disk Low (${diskPct}%)`,
          detailKo: `C: 드라이브 ${system.diskUsedGb} / ${system.diskTotalGb} GB 사용 중입니다.`,
          detailEn: `Drive C: is at ${system.diskUsedGb} / ${system.diskTotalGb} GB.`,
          metric: 'diskPct',
          value: diskPct,
          targetTab: 'overview',
        });
      }
    }

    // 2. RAM pressure
    if (system.ramTotalGb > 0) {
      const ramPct = Math.round((system.ramUsedGb / system.ramTotalGb) * 1000) / 10;
      if (ramPct >= th.ramCritPct) {
        push({
          id: 'ram_high:critical',
          code: 'ram_high',
          severity: 'critical',
          titleKo: `OS 메모리 포화 (${ramPct}%)`,
          titleEn: `OS Memory Critical (${ramPct}%)`,
          detailKo: `${system.ramUsedGb} / ${system.ramTotalGb} GB 사용 중 — 미사용 LLM 언로드 또는 WSL 종료를 권장합니다.`,
          detailEn: `${system.ramUsedGb} / ${system.ramTotalGb} GB used — unload idle LLMs or shut down WSL.`,
          metric: 'ramPct',
          value: ramPct,
          targetTab: 'ai-gpu',
        });
      } else if (ramPct >= th.ramWarnPct) {
        push({
          id: 'ram_high:warning',
          code: 'ram_high',
          severity: 'warning',
          titleKo: `OS 메모리 높음 (${ramPct}%)`,
          titleEn: `OS Memory High (${ramPct}%)`,
          detailKo: `${system.ramUsedGb} / ${system.ramTotalGb} GB 사용 중입니다.`,
          detailEn: `${system.ramUsedGb} / ${system.ramTotalGb} GB used.`,
          metric: 'ramPct',
          value: ramPct,
          targetTab: 'overview',
        });
      }
    }

    // 3. Commit memory pressure
    if (system.commitTotalGb > 0) {
      const commitPct = Math.round((system.commitUsedGb / system.commitTotalGb) * 1000) / 10;
      if (commitPct >= th.commitWarnPct) {
        push({
          id: 'commit_high',
          code: 'commit_high',
          severity: commitPct >= 93 ? 'critical' : 'warning',
          titleKo: `Commit 메모리 높음 (${commitPct}%)`,
          titleEn: `Commit Memory High (${commitPct}%)`,
          detailKo: `${system.commitUsedGb} / ${system.commitTotalGb} GB 예약됨`,
          detailEn: `${system.commitUsedGb} / ${system.commitTotalGb} GB committed`,
          metric: 'commitPct',
          value: commitPct,
          targetTab: 'overview',
        });
      }
    }

    // 4. GPU VRAM pressure
    if (system.vramTotalMb > 0) {
      const vramPct = Math.round((system.vramUsedMb / system.vramTotalMb) * 1000) / 10;
      if (vramPct >= th.vramWarnPct) {
        push({
          id: 'vram_high',
          code: 'vram_high',
          severity: vramPct >= 95 ? 'critical' : 'warning',
          titleKo: `GPU VRAM 높음 (${vramPct}%)`,
          titleEn: `GPU VRAM High (${vramPct}%)`,
          detailKo: `${(system.vramUsedMb / 1024).toFixed(1)} / ${(system.vramTotalMb / 1024).toFixed(0)} GB 사용 중`,
          detailEn: `${(system.vramUsedMb / 1024).toFixed(1)} / ${(system.vramTotalMb / 1024).toFixed(0)} GB in use`,
          metric: 'vramPct',
          value: vramPct,
          targetTab: 'ai-gpu',
        });
      }
    }

    // 5. GPU temperature
    if (typeof system.gpuTempC === 'number' && system.gpuTempC >= th.gpuTempWarnC) {
      const crit = system.gpuTempC >= th.gpuTempCritC;
      push({
        id: crit ? 'gpu_temp_high:critical' : 'gpu_temp_high:warning',
        code: 'gpu_temp_high',
        severity: crit ? 'critical' : 'warning',
        titleKo: `GPU 온도 ${crit ? '위험' : '주의'} (${system.gpuTempC}°C)`,
        titleEn: `GPU Temp ${crit ? 'Critical' : 'Elevated'} (${system.gpuTempC}°C)`,
        detailKo: `현재 GPU 전력 ${system.gpuPowerW ?? '--'}W · 쿨링 상태를 확인하세요.`,
        detailEn: `Current GPU draw ${system.gpuPowerW ?? '--'}W — verify airflow/cooling.`,
        metric: 'gpuTempC',
        value: system.gpuTempC,
        targetTab: 'ai-gpu',
      });
    }
  }

  // 6. Sudden RAM spike over the last ~5 minutes
  if (Array.isArray(telemetryHistory) && telemetryHistory.length >= 6) {
    const latest = telemetryHistory[telemetryHistory.length - 1];
    const cutoff = latest.ts - 5 * 60 * 1000;
    const baseline = telemetryHistory.find((p) => p.ts >= cutoff) || telemetryHistory[0];
    if (typeof latest?.ramPct === 'number' && typeof baseline?.ramPct === 'number') {
      const delta = Math.round((latest.ramPct - baseline.ramPct) * 10) / 10;
      if (delta >= th.ramSpikeDeltaPct) {
        push({
          id: 'ram_spike',
          code: 'ram_spike',
          severity: 'warning',
          titleKo: `최근 5분 RAM 급등 (+${delta}%p)`,
          titleEn: `Sudden RAM Spike (+${delta}%p in 5m)`,
          detailKo: `${baseline.ramPct}% → ${latest.ramPct}% 로 급증했습니다.`,
          detailEn: `Jumped from ${baseline.ramPct}% to ${latest.ramPct}% within 5 minutes.`,
          metric: 'ramSpike',
          value: delta,
          targetTab: 'overview',
        });
      }
    }
  }

  // 7. Tailscale Serve dangling proxies
  if (network?.serveEntries) {
    for (const entry of network.serveEntries) {
      if (entry.status === 'dangling') {
        push({
          id: `dangling_proxy:${entry.externalPort}:${entry.mountPath}`,
          code: 'dangling_proxy',
          severity: 'warning',
          titleKo: `깨진 Tailscale 프록시 (:${entry.externalPort} → :${entry.targetPort})`,
          titleEn: `Dangling Tailscale Proxy (:${entry.externalPort} → :${entry.targetPort})`,
          detailKo: `외부 포트 :${entry.externalPort}${entry.mountPath} 가 응답 없는 로컬 :${entry.targetPort} 을 가리킵니다.`,
          detailEn: `Serve endpoint :${entry.externalPort}${entry.mountPath} targets inactive local port :${entry.targetPort}.`,
          metric: 'danglingProxy',
          value: entry.targetPort,
          targetTab: 'network',
        });
      }
    }
  }

  // 8. Active task errors & degraded local HTTP health
  for (const it of items) {
    if (it.sourceType === 'task' && it.status !== 'disabled' && it.health === 'error') {
      push({
        id: `task_error:${it.id}`,
        code: 'task_error',
        severity: 'warning',
        titleKo: `작업 오류: ${it.displayName || it.name}`,
        titleEn: `Task Error: ${it.displayName || it.name}`,
        detailKo: `최근 종료 코드 ${it.lastExitCode} — 상세창에서 로그 및 명령을 확인하세요.`,
        detailEn: `Last exit code ${it.lastExitCode} — inspect logs and command.`,
        itemId: it.id,
        value: it.lastExitCode,
        targetTab: 'services',
      });
    }

    if (it.healthState === 'degraded') {
      push({
        id: `health_degraded:${it.id}`,
        code: 'health_degraded',
        severity: 'warning',
        titleKo: `헬스 저하: ${it.displayName || it.name}`,
        titleEn: `Health Degraded: ${it.displayName || it.name}`,
        detailKo: it.healthDetail || '로컬 HTTP 헬스체크에서 비정상 상태를 반환했습니다.',
        detailEn: it.healthDetail || 'Local HTTP health endpoint reported degraded status.',
        itemId: it.id,
        targetTab: 'services',
      });
    }
  }

  // 9. Wildcard (0.0.0.0) exposed warning-grade listeners
  if (network?.listeners) {
    for (const l of network.listeners) {
      if (l.bindingScope === 'wildcard' && l.health === 'warning') {
        push({
          id: `lan_exposed_warning:${l.port}`,
          code: 'lan_exposed_warning',
          severity: 'warning',
          titleKo: `외부 노출 주의 포트 (0.0.0.0:${l.port})`,
          titleEn: `Wildcard Exposed Port (0.0.0.0:${l.port})`,
          detailKo: `${l.itemName || l.processName} 이 모든 네트워크 인터페이스에 바인딩되어 있습니다.`,
          detailEn: `${l.itemName || l.processName} is bound on all network interfaces.`,
          itemId: l.itemId || undefined,
          value: l.port,
          targetTab: 'network',
        });
      }
    }
  }

  alerts.sort((a, b) => {
    const dis = Number(a.dismissed) - Number(b.dismissed);
    if (dis !== 0) return dis;
    return (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
  });

  const activeAlerts = alerts.filter((a) => !a.dismissed);
  return {
    alerts,
    counts: {
      total: alerts.length,
      active: activeAlerts.length,
      critical: activeAlerts.filter((a) => a.severity === 'critical').length,
      warning: activeAlerts.filter((a) => a.severity === 'warning').length,
      info: activeAlerts.filter((a) => a.severity === 'info').length,
    },
  };
}
