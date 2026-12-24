import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Drop-in replacement for native `<select>` inside content-protected windows.
 *
 * On Windows a native `<select>` popup is a separate top-level HWND (a Chromium
 * widget), so `win.setContentProtection(true)` (WDA_EXCLUDEFROMCAPTURE) does NOT
 * protect it — it renders on a shared screen while the rest of the app vanishes.
 * SafeSelect renders the listbox in a DOM portal inside the same protected
 * BrowserWindow document, so it is excluded from capture together with the app.
 *
 * Keeps the native `<select>` API surface used by the codebase:
 *   value, onChange(e.target.value), disabled, className, title (safe data-tip),
 *   aria-label, and <option value="…"> children.
 */

export interface SafeSelectChangeEvent {
  target: { value: string };
  currentTarget: { value: string };
}

export interface SafeSelectProps {
  value?: string | number;
  onChange?: (e: SafeSelectChangeEvent) => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
  children?: React.ReactNode;
}

interface OptionItem {
  value: string;
  label: string;
  disabled: boolean;
}

function nodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement(node)) {
    return nodeText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

function collectOptions(children: React.ReactNode): OptionItem[] {
  const out: OptionItem[] = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) {
      const txt = nodeText(child);
      if (txt) out.push({ value: txt, label: txt, disabled: false });
      return;
    }
    const p = child.props as { value?: string | number; children?: React.ReactNode; disabled?: boolean };
    const label = nodeText(p.children);
    const val = p.value !== undefined ? String(p.value) : label;
    out.push({ value: val, label, disabled: !!p.disabled });
  });
  return out;
}

export function SafeSelect(props: SafeSelectProps): React.ReactElement {
  const {
    value = '',
    onChange,
    disabled = false,
    className = '',
    title,
    style,
    children,
  } = props;
  const ariaLabel = props['aria-label'];
  const options = useMemo(() => collectOptions(children), [children]);
  const selectedIndex = useMemo(() => {
    const v = String(value);
    const i = options.findIndex((o) => o.value === v);
    return i >= 0 ? i : -1;
  }, [options, value]);

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(selectedIndex >= 0 ? selectedIndex : 0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 180,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(
      Math.max(r.width, 168),
      Math.min(340, Math.max(120, window.innerWidth - 16)),
    );
    const estH = Math.min(options.length * 31 + 8, 248);
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const spaceAbove = r.top - 8;
    const openUp = spaceBelow < estH && spaceAbove > spaceBelow;
    const top = openUp
      ? Math.max(8, r.top - estH - 4)
      : Math.max(8, Math.min(r.bottom + 4, window.innerHeight - estH - 8));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos({ top: Math.round(top), left: Math.round(left), width: Math.round(width) });
  }, [options.length]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    updatePosition();
    setOpen(true);
  }, [disabled, selectedIndex, updatePosition]);

  const closeMenu = useCallback(() => {
    setOpen(false);
  }, []);

  const choose = useCallback(
    (idx: number) => {
      const opt = options[idx];
      if (!opt || opt.disabled) return;
      onChange?.({ target: { value: opt.value }, currentTarget: { value: opt.value } });
      setOpen(false);
      triggerRef.current?.focus();
    },
    [options, onChange],
  );

  // Outside click / window blur / resize closes the dropdown (never leaks focus).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      // Scrolling inside the open listbox is fine; page/settings scrolling closes it.
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      updatePosition();
      setOpen(false);
    };
    const onResize = () => updatePosition();
    const onWinBlur = () => setOpen(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onWinBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onWinBlur);
    };
  }, [open, updatePosition]);

  // Keep the keyboard-highlighted option visible inside the listbox.
  useEffect(() => {
    if (!open || !menuRef.current) return;
    const item = menuRef.current.children[activeIndex] as HTMLElement | undefined;
    const menu = menuRef.current;
    if (!item) return;
    const itemTop = item.offsetTop;
    const itemBottom = itemTop + item.offsetHeight;
    if (itemTop < menu.scrollTop) menu.scrollTop = itemTop;
    else if (itemBottom > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = itemBottom - menu.clientHeight;
    }
  }, [open, activeIndex]);

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'Escape') {
      if (open) {
        // Do not bubble up to settings/popover Escape handlers and close the whole panel.
        e.stopPropagation();
        e.preventDefault();
        closeMenu();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) {
        openMenu();
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      let next = activeIndex;
      for (let i = 0; i < options.length; i++) {
        next = (next + delta + options.length) % options.length;
        if (!options[next]?.disabled) break;
      }
      if (options.length) setActiveIndex(next);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) openMenu();
      else choose(activeIndex);
    }
  };

  const label = selectedIndex >= 0 ? options[selectedIndex].label : options[0]?.label ?? '';
  const triggerClasses = ['safe-select-trigger', className, open ? 'open' : '']
    .filter(Boolean)
    .join(' ');

  const menuNode = open
    ? createPortal(
        <div
          ref={menuRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className="safe-select-menu"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          {options.map((o, i) => (
            <div
              key={`${o.value}-${i}`}
              role="option"
              aria-selected={i === selectedIndex}
              className={[
                'safe-select-option',
                i === selectedIndex ? 'selected' : '',
                i === activeIndex ? 'active' : '',
                o.disabled ? 'disabled' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onMouseEnter={() => !o.disabled && setActiveIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              <span className="safe-select-option-text">{o.label}</span>
              {i === selectedIndex && <span className="safe-select-check">✓</span>}
            </div>
          ))}
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClasses}
        style={style}
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={undefined}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="safe-select-label" title={undefined}>
          {label}
        </span>
        <svg className="safe-select-caret" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {menuNode}
    </>
  );
}
