// Lucian UX/UI Prompt #039 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#039
/**
 * Sliding frosted glass pill mode switcher with ResizeObserver recalibration
 * and roving keyboard arrow navigation.
 */

const MODE_ICONS = {
  server:
    '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5"></rect><rect x="3" y="14" width="18" height="6" rx="1.5"></rect><path d="M7 7h.01M7 17h.01"></path></svg>',
  focus:
    '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><circle cx="12" cy="12" r="3"></circle></svg>',
  battery:
    '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="7" width="17" height="10" rx="2"></rect><path d="M22 11v2M6 11h5"></path></svg>',
  spark:
    '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z"></path></svg>',
};

export function createModeSwitcher(tabsEl, pillEl, { onSelect }) {
  let currentSelectedId = null;

  function movePill() {
    const activeBtn = tabsEl.querySelector('.u039-tab[aria-selected="true"]');
    if (!activeBtn) {
      pillEl.style.setProperty('--w', '0px');
      return;
    }
    const x = activeBtn.offsetLeft;
    const w = activeBtn.offsetWidth;
    pillEl.style.setProperty('--x', `${x}px`);
    pillEl.style.setProperty('--w', `${w}px`);
  }

  const ro = new ResizeObserver(() => movePill());
  ro.observe(tabsEl);
  window.addEventListener('resize', movePill, { passive: true });

  function render({ modes, selectedModeId, activeModeId, lang }) {
    currentSelectedId = selectedModeId;
    tabsEl.querySelectorAll('.u039-tab').forEach((n) => n.remove());

    modes.forEach((mode) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'u039-tab';
      btn.setAttribute('role', 'tab');
      btn.dataset.modeId = mode.id;
      const isSelected = mode.id === selectedModeId;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.setAttribute('tabindex', isSelected ? '0' : '-1');

      const label = lang === 'en' ? mode.nameEn : mode.nameKo;
      const dot =
        mode.id === activeModeId
          ? '<span style="width:6px;height:6px;border-radius:50%;background:var(--ok);display:inline-block;flex:none;" aria-hidden="true"></span>'
          : '';

      const iconHtml = Object.hasOwn(MODE_ICONS, mode.icon) ? MODE_ICONS[mode.icon] : MODE_ICONS.spark;
      btn.innerHTML = `${iconHtml}<span>${escapeHtml(label)}</span>${dot}`;

      btn.addEventListener('click', () => {
        if (currentSelectedId !== mode.id) {
          onSelect(mode.id);
        }
      });

      btn.addEventListener('keydown', (e) => {
        const all = [...tabsEl.querySelectorAll('.u039-tab')];
        const idx = all.indexOf(btn);
        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % all.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + all.length) % all.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = all.length - 1;
        if (nextIdx >= 0) {
          e.preventDefault();
          const target = all[nextIdx];
          target.focus();
          onSelect(target.dataset.modeId);
        }
      });

      tabsEl.append(btn);
    });

    requestAnimationFrame(() => movePill());
  }

  return { render, recalibrate: movePill };
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
