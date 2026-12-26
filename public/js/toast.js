// Lucian UX/UI Prompt #435 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#435
/**
 * Stacked glass toast manager with hover expand/pause, swipe-to-dismiss,
 * live progress bar, and optional Undo action.
 */

const MAX_VISIBLE = 3;
const STACK_PEEK = 11;
const EXPAND_GAP = 10;

export function createToastManager(regionEl, { getUndoLabel = () => 'Undo' } = {}) {
  let items = [];
  let expanded = false;
  let paused = false;

  function setPaused(next) {
    if (paused === next) return;
    paused = next;
    regionEl.classList.toggle('is-paused', paused);
    const now = performance.now();
    for (const it of items) {
      if (paused) {
        if (it.timer) {
          clearTimeout(it.timer);
          it.timer = null;
          it.rem = Math.max(200, it.rem - (now - it.startedAt));
        }
      } else if (!it.closing && it.rem > 0) {
        it.startedAt = now;
        it.timer = setTimeout(() => dismiss(it.id), it.rem);
      }
    }
  }

  function layout() {
    let accY = 0;
    const total = items.length;
    items.forEach((it, idx) => {
      const el = it.el;
      const h = el.offsetHeight || 56;
      const isBack = !expanded && idx > 0;
      el.classList.toggle('is-back', isBack);
      el.style.zIndex = String(100 - idx);

      if (idx >= MAX_VISIBLE && !expanded) {
        el.style.setProperty('--y', `${-STACK_PEEK * (MAX_VISIBLE - 1)}px`);
        el.style.setProperty('--s', '0.86');
        el.style.setProperty('--o', '0');
        el.style.pointerEvents = 'none';
        return;
      }

      el.style.pointerEvents = 'auto';
      if (expanded) {
        el.style.setProperty('--y', `${-accY}px`);
        el.style.setProperty('--s', '1');
        el.style.setProperty('--o', '1');
        accY += h + EXPAND_GAP;
      } else {
        el.style.setProperty('--y', `${-idx * STACK_PEEK}px`);
        el.style.setProperty('--s', String(Math.max(0.86, 1 - idx * 0.055)));
        el.style.setProperty('--o', String(Math.max(0.55, 1 - idx * 0.2)));
      }
    });
    const hostHeight = expanded && accY > 0 ? accY : Math.max(64, total > 0 ? 58 + Math.min(total - 1, 2) * STACK_PEEK : 64);
    regionEl.style.height = `${hostHeight}px`;
  }

  function dismiss(id) {
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return;
    const it = items[idx];
    if (it.closing) return;
    it.closing = true;
    if (it.timer) clearTimeout(it.timer);
    it.el.style.setProperty('--o', '0');
    it.el.style.setProperty('--y', '16px');
    setTimeout(() => {
      it.el.remove();
      items = items.filter((x) => x.id !== id);
      layout();
    }, 220);
  }

  function attachSwipe(it) {
    const el = it.el;
    let startX = 0;
    let dx = 0;
    let dragging = false;

    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      dx = 0;
      el.classList.add('is-drag');
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dx = Math.max(0, e.clientX - startX);
      el.style.setProperty('--x', `${dx}px`);
      el.style.setProperty('--o', String(Math.max(0.15, 1 - dx / 220)));
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('is-drag');
      if (dx > 92) {
        el.style.setProperty('--x', '280px');
        dismiss(it.id);
      } else {
        el.style.setProperty('--x', '0px');
        el.style.setProperty('--o', '1');
      }
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  regionEl.addEventListener('pointerenter', () => {
    expanded = true;
    setPaused(true);
    layout();
  });
  regionEl.addEventListener('pointerleave', () => {
    expanded = false;
    setPaused(false);
    layout();
  });
  regionEl.addEventListener('focusin', () => {
    expanded = true;
    setPaused(true);
    layout();
  });
  regionEl.addEventListener('focusout', (e) => {
    if (!regionEl.contains(e.relatedTarget)) {
      expanded = false;
      setPaused(false);
      layout();
    }
  });

  function push({ text, tone = 'ok', duration = 5200, onUndo = null }) {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const el = document.createElement('div');
    el.className = `u435-t${tone === 'err' ? ' is-err' : tone === 'warn' ? ' is-warn' : ''}`;
    el.setAttribute('role', tone === 'err' ? 'alert' : 'status');
    el.style.setProperty('--y', '16px');
    el.style.setProperty('--o', '0');

    const iconSvg =
      tone === 'err'
        ? '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4m0 4h.01"></path><circle cx="12" cy="12" r="9"></circle></svg>'
        : tone === 'warn'
          ? '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4m0 4h.01M10.3 3.9L1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z"></path></svg>'
          : '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg>';

    const ic = document.createElement('span');
    ic.className = 'u435-ic';
    ic.innerHTML = iconSvg;

    const tx = document.createElement('span');
    tx.className = 'u435-tx';
    tx.textContent = text;

    el.append(ic, tx);

    if (typeof onUndo === 'function') {
      const un = document.createElement('button');
      un.type = 'button';
      un.className = 'u435-un';
      un.textContent = getUndoLabel();
      un.addEventListener('click', async () => {
        un.disabled = true;
        dismiss(id);
        await onUndo();
      });
      el.append(un);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'u435-x';
    closeBtn.setAttribute('aria-label', 'Dismiss');
    closeBtn.innerHTML =
      '<svg class="ico ico-sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg>';
    closeBtn.addEventListener('click', () => dismiss(id));
    el.append(closeBtn);

    const pb = document.createElement('span');
    pb.className = 'u435-pb';
    const bar = document.createElement('i');
    bar.style.animationDuration = `${duration}ms`;
    pb.append(bar);
    el.append(pb);

    const record = {
      id,
      el,
      rem: duration,
      startedAt: performance.now(),
      timer: null,
      closing: false,
    };

    if (!paused) {
      record.timer = setTimeout(() => dismiss(id), duration);
    }

    attachSwipe(record);
    regionEl.append(el);
    items.unshift(record);
    if (items.length > 5) {
      const oldest = items.pop();
      if (oldest.timer) clearTimeout(oldest.timer);
      oldest.el.remove();
    }

    requestAnimationFrame(() => layout());
    return id;
  }

  return { push, dismiss };
}
