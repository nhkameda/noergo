'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isComposing, useWorkspace } from './context';
import { IconMore, IconSizeLarge, IconSizeSmall } from './icons';
import { colorName, PALETTE } from './model';

/**
 * A menu in the browser's top layer (the Popover API): Esc and a click outside close it,
 * and focus returns to the button by itself.
 */
export function Menu({ label, children, icon = <IconMore />, className = 'w-icon-btn', panelClassName }: { label: string; children: (close: () => void) => ReactNode; icon?: ReactNode; className?: string; panelClassName?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const place = () =>
    requestAnimationFrame(() => {
      const b = button.current?.getBoundingClientRect();
      const p = panel.current;
      if (!b || !p) return;
      const width = p.offsetWidth;
      const height = p.offsetHeight;
      p.style.left = `${Math.max(8, Math.min(b.right - width, window.innerWidth - width - 8))}px`;
      p.style.top = `${b.bottom + height + 8 > window.innerHeight ? Math.max(8, b.top - height - 4) : b.bottom + 4}px`;
      // The item that is current, when there is one (the open board): else the first.
      (p.querySelector<HTMLElement>('[aria-current="page"]') ?? p.querySelector<HTMLElement>('button, input, select, a'))?.focus();
    });
  return (
    <>
      <button ref={button} type="button" className={className} aria-label={label} title={label} popoverTarget={id} aria-haspopup="true" onClick={place}>
        {icon}
      </button>
      <div ref={panel} id={id} popover="auto" className={panelClassName ? `w-menu ${panelClassName}` : 'w-menu'} role="group" aria-label={label}>
        {children(() => document.getElementById(id)?.hidePopover())}
      </div>
    </>
  );
}

/**
 * Asks before something that throws work away and cannot be undone: a modal dialog in the
 * top layer, the choice that keeps everything focused first. Esc, a click outside and that
 * choice close it; the other runs `onProceed` (a form action: it may call a server action).
 */
export function Confirm({ label, message, keep, proceed, onKeep, onProceed }: { label: string; message: string; keep: string; proceed: string; onKeep: () => void; onProceed: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const said = useId();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="w-confirm"
      role="alertdialog"
      aria-label={label}
      aria-describedby={said}
      onClose={onKeep}
      onCancel={(e) => busy && e.preventDefault()}
      onClick={(e) => !busy && e.target === dialog.current && dialog.current?.close()}
    >
      {/* The box fills the dialog: a click that lands on the dialog itself is on the backdrop. */}
      <div className="w-confirm__box">
        <p id={said} className="w-confirm__text">
          {message}
        </p>
        <form
          className="w-confirm__actions"
          action={async () => {
            setBusy(true);
            try {
              await onProceed();
            } finally {
              setBusy(false);
            }
          }}
        >
          <button type="button" className="nr-btn nr-btn--sm nr-btn--fantasma" disabled={busy} autoFocus onClick={() => dialog.current?.close()}>
            {keep}
          </button>
          <button type="submit" className="nr-btn nr-btn--sm nr-btn--perigo" disabled={busy}>
            {proceed}
          </button>
        </form>
      </div>
    </dialog>
  );
}

/** The content colours as a radio group; "none" first. */
export function Swatches({ value, onChange, label }: { value: string | null; onChange: (hex: string | null) => void; label: string }) {
  const t = useTranslations('app');
  const current = colorName(value) ?? null;
  return (
    <div className="w-swatches" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={current === null} className="w-swatch w-swatch--none" aria-label={t('noColor')} title={t('noColor')} onClick={() => onChange(null)} />
      {PALETTE.map((c) => (
        <button key={c.name} type="button" role="radio" aria-checked={current === c.name} className="w-swatch" data-cor={c.name} aria-label={t(`colors.${c.name}`)} title={t(`colors.${c.name}`)} onClick={() => onChange(c.hex)} />
      ))}
    </div>
  );
}

/**
 * A text that turns into a field: Enter saves, Esc gives up, leaving the field saves.
 * Used to rename boards and columns and to create them.
 */
export function InlineEdit({
  value,
  onSave,
  onCancel,
  label,
  placeholder,
  maxLength,
  className,
}: {
  value: string;
  onSave: (v: string) => void;
  onCancel: () => void;
  label: string;
  placeholder?: string;
  maxLength: number;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = text.trim();
    if (save && v && v !== value) onSave(v);
    else onCancel();
  };
  return (
    <input
      className={className ?? 'w-inline-input'}
      aria-label={label}
      placeholder={placeholder}
      value={text}
      maxLength={maxLength}
      autoFocus
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isComposing(e)) {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

/**
 * What the columns and the cards add to the bottom bar, on its right: what is on the
 * board, and a size slider. The bar's left holds the workspace's own tools.
 */
export function ViewFoot({ lanes, notes, children }: { lanes: number; notes: number; children: ReactNode }) {
  const t = useTranslations('app');
  const { foot } = useWorkspace();
  if (!foot) return null;
  return createPortal(
    <>
      <span className="w-foot__count">{t('zoom.summary', { lanes, notes })}</span>
      {children}
    </>,
    foot,
  );
}

/**
 * A size slider: smaller to the left, larger to the right. The end icons step it. The
 * value may run backwards (cards: larger means fewer per row); `valueText` says what it is.
 */
export function ZoomSlider({
  label,
  value,
  min,
  max,
  step,
  valueText,
  onChange,
  onStep,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  valueText: string;
  onChange: (value: number) => void;
  onStep: (direction: -1 | 1) => void;
}) {
  const t = useTranslations('app');
  return (
    <div className="w-zoom" role="group" aria-label={label}>
      <button type="button" className="w-zoom__end" onClick={() => onStep(-1)} aria-label={t('zoom.smaller')} title={t('zoom.smaller')}>
        <IconSizeSmall />
      </button>
      <input type="range" className="w-zoom__range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={valueText} title={valueText} onChange={(e) => onChange(Number(e.target.value))} />
      <button type="button" className="w-zoom__end" onClick={() => onStep(1)} aria-label={t('zoom.larger')} title={t('zoom.larger')}>
        <IconSizeLarge />
      </button>
    </div>
  );
}
