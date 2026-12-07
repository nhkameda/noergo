'use client';

import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

const label = { fontSize: 'var(--nr-text-sm)', fontWeight: 'var(--nr-weight-semibold)' } as const;

/** A button that puts `value` on the clipboard and says so for two seconds. */
export function CopyButton({ value, describedBy }: { value: string; describedBy?: string }) {
  const t = useTranslations('agents');
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="nr-btn nr-btn--sm"
      aria-describedby={describedBy}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        });
      }}
    >
      {copied ? t('copied') : t('copy')}
    </button>
  );
}

/**
 * A value to copy. Short ones sit in a read-only input; `block` ones (commands, config)
 * wrap inside their box, so a long address never pushes the page sideways on a phone.
 * Several can share a page: the id is unique unless one is given.
 */
export function CopyField({ label: text, value, id, block = false }: { label: string; value: string; id?: string; block?: boolean }) {
  const generated = useId();
  const field = id ?? `nr-copy${generated.replace(/[^A-Za-z0-9_-]/g, '')}`;
  if (block) {
    return (
      <div className="nr-campo">
        <span id={`${field}-label`} style={label}>
          {text}
        </span>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'start', flexWrap: 'wrap' }}>
          <pre
            id={field}
            aria-labelledby={`${field}-label`}
            style={{
              flex: '1 1 16rem',
              minWidth: 0,
              margin: 0,
              padding: '0.625rem 1rem',
              border: '1px solid var(--nr-border-strong)',
              borderRadius: 'var(--nr-radius-md)',
              background: 'var(--nr-surface)',
              fontFamily: 'var(--nr-font-mono)',
              fontSize: 'var(--nr-text-sm)',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            {value}
          </pre>
          <CopyButton value={value} describedBy={`${field}-label`} />
        </div>
      </div>
    );
  }
  return (
    <div className="nr-campo">
      <label htmlFor={field}>{text}</label>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <input id={field} readOnly value={value} onFocus={(e) => e.currentTarget.select()} style={{ flex: '1 1 16rem', minWidth: 0, fontFamily: 'var(--nr-font-mono)' }} />
        <CopyButton value={value} describedBy={field} />
      </div>
    </div>
  );
}
