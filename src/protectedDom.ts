/**
 * Capture-safe DOM guards for content-protected windows (Windows WDA_EXCLUDEFROMCAPTURE
 * and macOS NSWindowSharingNone).
 *
 * Why this exists (measured on Windows 11, 2026-12-24):
 * `setContentProtection(true)` only protects the top-level BrowserWindow HWND. Two
 * browser-native UI surfaces get their OWN top-level HWNDs and therefore bypass it
 * completely and show up on a shared screen:
 *   1. native `title="…"` hover tooltips (separate tooltip HWND);
 *   2. native `<select>` dropdown popups (see SafeSelect.tsx for #2).
 * Also, hover states inside the invisible window still run when mouse events are
 * forwarded, and cursor shapes follow hit-testing unless we neutralise them.
 *
 * What this guard does:
 *  - moves every `title` attribute to `data-tip` (and removes `title`) on a
 *    MutationObserver microtask AND synchronously on pointerover/focusin, before
 *    Chromium's tooltip dwell timer can schedule a native tooltip;
 *  - renders the tooltip text in a single plain DOM element INSIDE the protected
 *    document — invisible to screen share, still readable by the local user;
 *  - optionally sets `data-stealth="true"` on <html> so the stylesheet can pin
 *    `cursor: default` (preventing pointer/I-beam shape tells while invisible).
 *
 * Pure DOM, zero React imports: safe to call before createRoot in every renderer.
 */

declare global {
  interface Window {
    __mcProtectedDomInstalled?: boolean;
  }
}

function moveTitleToTip(el: Element): void {
  if (!el.hasAttribute('title')) return;
  const val = (el.getAttribute('title') || '').trim();
  el.removeAttribute('title');
  if (val && !el.hasAttribute('data-tip')) {
    el.setAttribute('data-tip', val);
  }
}

/** Strip native tooltips on one target and its ancestors (sync, capture phase). */
export function stripNativeTitlesFrom(target: EventTarget | null): void {
  let cur: Node | null = target instanceof Node ? target : null;
  for (let depth = 0; cur && depth < 8; depth++) {
    if (cur instanceof Element) {
      moveTitleToTip(cur);
      cur = cur.parentElement;
      continue;
    }
    if (cur.nodeType === Node.TEXT_NODE) {
      cur = cur.parentNode;
      continue;
    }
    cur = cur.parentNode;
  }
}

export function installProtectedDomGuards(opts?: { forceCursorDefault?: boolean }): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__mcProtectedDomInstalled) {
    if (opts?.forceCursorDefault) document.documentElement.dataset.stealth = 'true';

    return;
  }
  window.__mcProtectedDomInstalled = true;
  if (!document.getElementById('mc-stealth-cursor-style')) {
    const st = document.createElement('style');
    st.id = 'mc-stealth-cursor-style';
    st.textContent =
      'html[data-stealth="true"], html[data-stealth="true"] * { cursor: default !important; }';
    document.head.appendChild(st);
  }

  if (opts?.forceCursorDefault) document.documentElement.dataset.stealth = 'true';

  // Tooltip bubble rendered inside this window's own DOM tree → protected by WDA.
  const tip = document.createElement('div');
  tip.id = 'mc-safe-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.style.cssText = [
    'position:fixed',
    'left:0px',
    'top:0px',
    'display:none',
    'z-index:2147483647',
    'pointer-events:none',
    'max-width:min(340px, calc(100vw - 16px))',
    'padding:6px 9px',
    'font-size:12px',
    'line-height:1.45',
    'white-space:pre-wrap',
    'word-break:break-word',
    'border-radius:6px',
    'background:#1e2430',
    'color:#f2f4f8',
    'border:1px solid rgba(150,165,190,0.35)',
    'box-shadow:0 6px 20px rgba(0,0,0,0.35)',
  ].join(';');
  document.body.appendChild(tip);

  let tipFor: Element | null = null;
  let showTimer: number | null = null;

  const hideTip = (): void => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
    tipFor = null;
    tip.style.display = 'none';
  };

  const positionTip = (anchor: Element): void => {
    const r = anchor.getBoundingClientRect();
    tip.style.visibility = 'hidden';
    tip.style.display = 'block';
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = r.left + 12;
    let top = r.bottom + 8;
    if (top + th > window.innerHeight - 8) top = Math.max(8, r.top - th - 8);
    if (left + tw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - tw - 8);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.style.visibility = 'visible';
  };

  const scheduleTip = (anchor: Element): void => {
    const text = (anchor.getAttribute('data-tip') || '').trim();
    if (!text) return;
    if (tipFor === anchor && tip.style.display === 'block') return;
    if (showTimer !== null) window.clearTimeout(showTimer);
    tipFor = anchor;
    showTimer = window.setTimeout(() => {
      showTimer = null;
      if (!anchor.isConnected) {
        hideTip();
        return;
      }
      const current = anchor.getAttribute('data-tip')?.trim();
      if (!current) {
        hideTip();
        return;
      }
      tip.textContent = current;
      positionTip(anchor);
    }, 380);
  };

  // Initial sweep (any server-rendered / pre-existing markup)
  document.querySelectorAll('[title]').forEach(moveTitleToTip);

  // MutationObserver catches React renders and `el.title = …` property sets
  // (HTMLTitleElement reflects to the title content attribute) within a microtask.
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes' && m.target instanceof Element) {
        moveTitleToTip(m.target);
        continue;
      }
      m.addedNodes.forEach((n) => {
        if (!(n instanceof Element)) return;
        moveTitleToTip(n);
        n.querySelectorAll('[title]').forEach(moveTitleToTip);
      });
    }
  });
  mo.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['title'],
  });

  const onPointerOver = (e: PointerEvent | MouseEvent): void => {
    stripNativeTitlesFrom(e.target);
    const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
    if (t) scheduleTip(t);
    else if (tipFor && e.target instanceof Node && !tipFor.contains(e.target)) hideTip();
  };
  document.addEventListener('pointerover', onPointerOver, { capture: true, passive: true });
  document.addEventListener('mouseover', onPointerOver, { capture: true, passive: true });

  document.addEventListener(
    'pointerout',
    (e) => {
      if (!tipFor) return;
      const next = e.relatedTarget;
      if (!(next instanceof Node) || !tipFor.contains(next)) hideTip();
    },
    { capture: true, passive: true },
  );
  document.addEventListener('pointerdown', hideTip, { capture: true, passive: true });
  document.addEventListener('focusin', (e) => {
    stripNativeTitlesFrom(e.target);
    const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
    if (t) scheduleTip(t);
    else hideTip();
  }, { capture: true, passive: true });
  document.addEventListener('focusout', hideTip, { capture: true, passive: true });
  document.addEventListener('wheel', hideTip, { capture: true, passive: true });
  document.addEventListener('scroll', hideTip, { capture: true, passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideTip();
  }, { capture: true, passive: true });
  window.addEventListener('blur', hideTip);
}
