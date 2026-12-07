import type { ReactNode } from 'react';
import { CopyField } from './Copy';

export interface ClientLink {
  href: string;
  label: string;
}

/**
 * A web page opens in a new tab and learns nothing of this one; a custom scheme
 * (cursor:, vscode:) hands off to an installed app and stays a plain anchor.
 */
function external(href: string) {
  return href.startsWith('https:') ? { target: '_blank', rel: 'noreferrer' } : {};
}

/** One assistant on the Agents page: what to click or copy, and what it can do once connected. */
export function ClientCard({
  id,
  name,
  where,
  action,
  secondary,
  steps,
  copies = [],
  facts = [],
}: {
  id: string;
  name: string;
  where?: string;
  action?: ClientLink;
  secondary?: ClientLink;
  steps: ReactNode;
  copies?: { label: string; value: string }[];
  facts?: { label: string; text: string }[];
}) {
  const heading = `agent-${id}-name`;
  return (
    <article id={`agent-${id}`} className="nr-card" aria-labelledby={heading} style={{ padding: '1.25rem 1.25rem 1.25rem 1.5rem', gap: '0.75rem', minWidth: 0 }}>
      <header style={{ display: 'grid', gap: '0.125rem' }}>
        <h3 id={heading} style={{ margin: 0, fontSize: 'var(--nr-text-lg)', fontWeight: 'var(--nr-weight-bold)' }}>
          {name}
        </h3>
        {where && <p style={{ margin: 0, fontSize: 'var(--nr-text-sm)', color: 'var(--nr-text-muted)' }}>{where}</p>}
      </header>
      {action && (
        <a className="nr-btn nr-btn--primario" href={action.href} {...external(action.href)} style={{ justifySelf: 'start', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'center', lineHeight: 1.2 }}>
          {action.label}
        </a>
      )}
      <p style={{ margin: 0 }}>{steps}</p>
      {copies.map((c) => (
        <CopyField key={c.label} block label={c.label} value={c.value} />
      ))}
      {secondary && (
        <p style={{ margin: 0, fontSize: 'var(--nr-text-sm)' }}>
          <a href={secondary.href} {...external(secondary.href)} style={{ color: 'var(--nr-primary)', textUnderlineOffset: '0.2em' }}>
            {secondary.label}
          </a>
        </p>
      )}
      {facts.length > 0 && (
        <dl style={{ display: 'grid', gap: '0.5rem', margin: 0, paddingTop: '0.75rem', borderTop: '1px solid var(--nr-border)', fontSize: 'var(--nr-text-sm)' }}>
          {facts.map((f) => (
            <div key={f.label} style={{ display: 'flex', flexWrap: 'wrap', columnGap: '0.75rem', rowGap: '0.125rem' }}>
              <dt style={{ flex: '0 0 8.5rem', fontWeight: 'var(--nr-weight-semibold)' }}>{f.label}</dt>
              <dd style={{ flex: '1 1 18rem', margin: 0, color: 'var(--nr-text-muted)' }}>{f.text}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  );
}
