/**
 * Zero-dependency SVG area + line sparkline renderer for DockShift v2.0.
 * Uses CSS design tokens for seamless light/dark optical glass integration.
 */

function esc(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeCssVar(name) {
  return /^--[a-z0-9-]+$/i.test(String(name || '')) ? name : '--accent';
}

export function renderSparklineCard(hostEl, {
  title,
  valueText,
  subText,
  series = [],
  maxValue = 100,
  minValue = 0,
  colorVar = '--accent',
  unit = '%',
  badgeText = '',
  badgeClass = 'badge-standby',
  peakLabel = 'Peak',
} = {}) {
  if (!hostEl) return;
  const cleanVals = series
    .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null))
    .filter((v) => v !== null);

  const w = 220;
  const h = 52;
  const padY = 4;
  const usableH = h - padY * 2;
  const span = Math.max(1e-6, maxValue - minValue);

  let svgInner = '';
  let endDotHtml = '';
  let peakText = '';
  const safeColor = safeCssVar(colorVar);
  const safeGradId = `spg-${String(hostEl.id || Math.random().toString(36).slice(2, 6)).replace(/[^a-z0-9_-]/gi, '')}`;

  if (cleanVals.length >= 2) {
    const peak = Math.max(...cleanVals);
    peakText = `${peakLabel} ${Number.isInteger(peak) ? peak : peak.toFixed(1)}${unit}`;
    const stepX = w / (cleanVals.length - 1);
    const pts = cleanVals.map((v, idx) => {
      const clamped = Math.max(minValue, Math.min(maxValue, v));
      const x = (idx * stepX).toFixed(1);
      const y = (padY + usableH - ((clamped - minValue) / span) * usableH).toFixed(1);
      return `${x},${y}`;
    });
    const lastPt = pts[pts.length - 1].split(',');
    const lastTopPct = ((Number(lastPt[1]) / h) * 100).toFixed(2);
    const linePath = `M ${pts.join(' L ')}`;
    const areaPath = `${linePath} L ${w},${h} L 0,${h} Z`;
    svgInner = `
      <defs>
        <linearGradient id="${safeGradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(${safeColor})" stop-opacity="0.32" />
          <stop offset="100%" stop-color="var(${safeColor})" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#${safeGradId})" />
      <path d="${linePath}" fill="none" stroke="var(${safeColor})" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" />
    `;
    endDotHtml = `<span style="position:absolute;right:-3px;top:${lastTopPct}%;width:7px;height:7px;border-radius:50%;transform:translateY(-50%);background:var(${safeColor});pointer-events:none;"></span>`;
  } else {
    svgInner = `<line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="var(--glass-border-strong)" stroke-width="1.5" stroke-dasharray="4 4" />`;
  }

  hostEl.innerHTML = `
    <div class="spark-head">
      <span class="spark-title">${esc(title)}</span>
      ${badgeText ? `<span class="badge ${esc(badgeClass)} num">${esc(badgeText)}</span>` : `<span class="spark-peak num">${esc(peakText)}</span>`}
    </div>
    <div class="spark-val-row">
      <span class="spark-val num">${esc(valueText)}</span>
      ${badgeText && peakText ? `<span class="spark-peak num">${esc(peakText)}</span>` : ''}
    </div>
    <div class="spark-svg-wrap" style="position:relative;" aria-hidden="true">
      <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="spark-svg">${svgInner}</svg>
      ${endDotHtml}
    </div>
    <div class="spark-sub num">${esc(subText)}</div>
  `;
}
