// Lucian UX/UI Prompt #472 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#472
/**
 * Interactive segmented RAM / background allocation bar with hover/focus spotlight
 * and click-to-filter category integration.
 */

const SEGMENT_ORDER = ['ai-llm', 'virtualization', 'dev-bridge', 'desktop-tray', 'os-other', 'free'];

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatGb(gb) {
  if (gb < 0.1 && gb > 0) return `${Math.round(gb * 1024)} MB`;
  return `${gb.toFixed(1)} GB`;
}

export function createResourceBar(hostEl, { onSelectCategory = null } = {}) {
  let activeKey = null;
  let lastSegments = [];

  function setHighlight(key) {
    activeKey = key;
    const isHl = Boolean(key);
    hostEl.classList.toggle('is-hl', isHl);
    hostEl.querySelectorAll('.u472-s, .u472-lg button').forEach((node) => {
      node.classList.toggle('is-on', isHl && node.dataset.k === key);
    });
    const si = hostEl.querySelector('.u472-si');
    if (si && key) {
      const seg = lastSegments.find((s) => s.key === key);
      if (seg) {
        si.innerHTML = `<i style="background:var(${esc(seg.colorVar)})"></i><span>${esc(seg.label)}</span><b>${esc(formatGb(seg.gb))}</b><em>(${esc(seg.pct)}%)</em>`;
      }
    }
  }

  function render({ system, items, categories, t, lang }) {
    const totalGb = Math.max(1, Number(system?.ramTotalGb || 16));
    const usedGb = Math.min(totalGb, Math.max(0, Number(system?.ramUsedGb || 0)));

    // Sum live RAM per tracked category (convert MB -> GB)
    const byCat = {
      'ai-llm': 0,
      virtualization: 0,
      'dev-bridge': 0,
      'desktop-tray': 0,
      'os-other': 0,
    };

    for (const it of items || []) {
      const mb = Number(it.ramMb || 0);
      if (mb <= 0) continue;
      if (Object.prototype.hasOwnProperty.call(byCat, it.category)) {
        byCat[it.category] += mb / 1024;
      } else {
        byCat['os-other'] += mb / 1024;
      }
    }

    // Separate unattributed OS/kernel/browser baseline honestly into 'os-other'
    const trackedSum = Object.values(byCat).reduce((a, b) => a + b, 0);
    const osBaseline = Math.max(0, usedGb - trackedSum);
    byCat['os-other'] += osBaseline;

    const freeGb = Math.max(0, totalGb - usedGb);

    const catMap = new Map((categories || []).map((c) => [c.id, lang === 'en' ? c.labelEn : c.labelKo]));
    const colorVars = {
      'ai-llm': '--seg-ai',
      virtualization: '--seg-wsl',
      'dev-bridge': '--seg-dev',
      'desktop-tray': '--seg-tray',
      'os-other': '--seg-os',
      free: '--seg-free',
    };

    lastSegments = SEGMENT_ORDER.map((key) => {
      const gb = key === 'free' ? freeGb : byCat[key] || 0;
      const pct = Math.round((gb / totalGb) * 100);
      const label =
        key === 'free'
          ? t('meterFree')
          : key === 'os-other'
            ? t('meterOsOther')
            : catMap.get(key) || key;
      return { key, gb, pct, label, colorVar: colorVars[key] };
    });

    const segmentsHtml = lastSegments
      .filter((s) => s.key === 'free' || s.gb > 0.04)
      .map((s) => {
        const w = s.key === 'free' ? '' : `style="--u472-w:${Math.max(2.2, (s.gb / totalGb) * 100).toFixed(2)}%"`;
        return `<span class="u472-s" data-k="${esc(s.key)}" ${w} tabindex="0" role="button" aria-label="${esc(s.label)}: ${esc(formatGb(s.gb))}"></span>`;
      })
      .join('');

    const legendHtml = lastSegments
      .map(
        (s) =>
          `<li><button type="button" data-k="${esc(s.key)}"><i></i><span>${esc(s.label)}</span><span class="num" style="color:var(--ink-3)">${esc(formatGb(s.gb))}</span></button></li>`,
      )
      .join('');

    hostEl.innerHTML = `
      <div class="u472-c">
        <div class="u472-hd">
          <span class="u472-title">${esc(t('meterTitle'))}</span>
          <div class="u472-sw">
            <span class="u472-us"><b>${usedGb.toFixed(1)} GB</b> / ${totalGb.toFixed(1)} GB</span>
            <span class="u472-si" aria-live="polite"></span>
          </div>
        </div>
        <div class="u472-bar">${segmentsHtml}</div>
        <ul class="u472-lg">${legendHtml}</ul>
      </div>
    `;

    hostEl.querySelectorAll('.u472-s, .u472-lg button').forEach((node) => {
      const k = node.dataset.k;
      node.addEventListener('pointerenter', () => setHighlight(k));
      node.addEventListener('focus', () => setHighlight(k));
      node.addEventListener('pointerleave', () => setHighlight(null));
      node.addEventListener('blur', () => setHighlight(null));
      node.addEventListener('click', () => {
        if (typeof onSelectCategory === 'function') {
          onSelectCategory(k === 'free' || k === 'os-other' ? 'all' : k);
        }
      });
      node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (typeof onSelectCategory === 'function') {
            onSelectCategory(k === 'free' || k === 'os-other' ? 'all' : k);
          }
        }
      });
    });

    if (activeKey) setHighlight(activeKey);
  }

  return { render };
}
