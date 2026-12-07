import { DomainError, funnelOverview, type FunnelCounts } from '@noergo/core';
import type { Locale } from '@noergo/i18n';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AdminShell } from '@/components/admin/AdminShell';
import { requireAdmin } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'admin' });
  return { title: t('pageTitle'), robots: { index: false, follow: false } };
}

/** The five steps, in the order the page reads them. Not nested: each is a share of `accounts`. */
const STEPS: readonly (keyof FunnelCounts)[] = ['accounts', 'changed', 'cameBack', 'connected', 'agentWrote'];

const card = { display: 'grid', gap: '0.75rem', padding: '1.5rem', minWidth: 0, alignContent: 'start' } as const;
const muted = { margin: 0, fontSize: 'var(--nr-text-sm)', color: 'var(--nr-text-muted)' } as const;
const cell = { padding: '0.5rem 0.75rem', textAlign: 'end', whiteSpace: 'nowrap', borderTop: '1px solid var(--nr-border)' } as const;
const head = { ...cell, fontSize: 'var(--nr-text-sm)', fontWeight: 600, color: 'var(--nr-text-muted)', verticalAlign: 'bottom', borderTop: 0 } as const;
const first = { textAlign: 'start', paddingInlineStart: 0 } as const;
// A row of zeros stays, quieter: an empty week is information too.
const dim = { color: 'var(--nr-text-subtle)' } as const;

/**
 * The funnel of the instance: how many accounts reached each step, by week of signup, by the
 * label of the site's link they came from, and by agent. Numbers only; nothing on this page
 * names a person.
 */
export default async function AdminOverviewPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = (await params) as { locale: Locale };
  setRequestLocale(locale);
  const adminId = await requireAdmin();
  const o = await funnelOverview(adminId).catch((err: unknown) => {
    // Taken off NOERGO_ADMIN_EMAILS between the two checks: the same answer as requireAdmin.
    if (err instanceof DomainError && err.code === 'forbidden') notFound();
    throw err;
  });
  const t = await getTranslations('admin.overview');
  const format = await getFormatter();
  const count = (n: number) => format.number(n);
  const share = (n: number, of: number) => (of > 0 ? n / of : 0);
  const percent = (n: number, of: number) => format.number(share(n, of), { style: 'percent', maximumFractionDigits: 1 });
  // A week is its Monday, as a UTC day; the formatter's time zone is UTC (i18n/request.ts).
  const weekOf = (day: string) => format.dateTime(new Date(`${day}T00:00:00Z`), { dateStyle: 'medium' });
  const columns = STEPS.map((s) => t(`columns.${s}`));
  const counts = (c: FunnelCounts) => STEPS.map((s) => c[s]);

  const steps = (id: string, title: string, c: FunnelCounts) => (
    <section className="nr-card" aria-labelledby={id} style={card}>
      <h2 id={id} className="nr-h3" style={{ margin: 0 }}>
        {title}
      </h2>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.875rem' }}>
        {STEPS.map((s) => (
          <li key={s} style={{ display: 'grid', gap: '0.375rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'baseline', justifyContent: 'space-between' }}>
              <span style={{ minWidth: 0 }}>{t(`steps.${s}`)}</span>
              <span style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'baseline', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                <strong>{count(c[s])}</strong>
                <span style={{ minWidth: '3.25rem', textAlign: 'end', fontSize: 'var(--nr-text-sm)', color: 'var(--nr-text-muted)' }}>{percent(c[s], c.accounts)}</span>
              </span>
            </div>
            <div aria-hidden="true" style={{ height: 8, borderRadius: 'var(--nr-radius-full)', background: 'var(--nr-fill-active)', overflow: 'hidden' }}>
              <div style={{ width: `${share(c[s], c.accounts) * 100}%`, height: '100%', borderRadius: 'inherit', background: 'var(--nr-accent)' }} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );

  const withAgents = o.byClient.some((c) => c.connections > 0);

  return (
    <AdminShell locale={locale} section="overview">
      <p className="nr-lead" style={{ margin: 0, fontSize: 'var(--nr-text-lg)' }}>
        {t('lead')}
      </p>
      <div style={{ display: 'grid', gap: '1.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))', minWidth: 0 }}>
        {steps('overview-all', t('all'), o.total)}
        {steps('overview-recent', t('recent'), o.last30Days)}
      </div>

      <Section id="overview-weeks" title={t('weeks.title')} hint={t('weeks.hint')}>
        <Table head={[t('weeks.week'), ...columns]}>
          {o.weeks.toReversed().map((w) => (
            <tr key={w.week} style={w.accounts === 0 ? dim : undefined}>
              <th scope="row" style={{ ...cell, ...first, fontWeight: 400 }}>
                {weekOf(w.week)}
              </th>
              <Numbers values={counts(w)} format={count} />
            </tr>
          ))}
        </Table>
      </Section>

      <Section id="overview-refs" title={t('refs.title')} hint={t('refs.hint')}>
        <Table head={[t('refs.ref'), ...columns]}>
          {o.byRef.map((r) => (
            <tr key={r.ref ?? ''}>
              <th scope="row" style={{ ...cell, ...first, fontWeight: 400 }}>
                {r.ref === null ? <span style={{ color: 'var(--nr-text-muted)' }}>{t('refs.none')}</span> : <span className="nr-mono">{r.ref}</span>}
              </th>
              <Numbers values={counts(r)} format={count} />
            </tr>
          ))}
        </Table>
      </Section>

      <Section id="overview-agents" title={t('agents.title')} hint={t('agents.hint')}>
        {withAgents ? (
          <Table head={[t('agents.agent'), t('agents.connections'), t('agents.accounts'), t('agents.wrote'), t('agents.accountsWrote')]}>
            {o.byClient.map((c) => (
              <tr key={`${c.kind}:${c.client}`} style={c.connections === 0 ? dim : undefined}>
                <th scope="row" style={{ ...cell, ...first, fontWeight: 400, whiteSpace: 'normal', minWidth: '8rem', maxWidth: '16rem', overflowWrap: 'anywhere' }}>
                  {c.kind === 'token' ? t('agents.tokens') : c.client.trim() || <span style={{ color: 'var(--nr-text-muted)' }}>{t('agents.unnamed')}</span>}
                </th>
                <Numbers values={[c.connections, c.accounts, c.wrote, c.accountsWrote]} format={count} />
              </tr>
            ))}
          </Table>
        ) : (
          <p style={{ margin: 0 }}>{t('agents.none')}</p>
        )}
      </Section>

      <p style={{ ...muted, maxWidth: '44rem' }}>{t('note')}</p>
    </AdminShell>
  );
}

/** A card with a heading and one line on how to read it. */
function Section({ id, title, hint, children }: { id: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section className="nr-card" aria-labelledby={id} style={card}>
      <div style={{ display: 'grid', gap: '0.25rem' }}>
        <h2 id={id} className="nr-h3" style={{ margin: 0 }}>
          {title}
        </h2>
        <p style={muted}>{hint}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * A shadow on the side where more columns hide: covers in the card's colour scroll with the
 * table (local) and hide the shadows (scroll) once an edge is reached, so a table that fits
 * shows none.
 */
const scrollShadows = [
  'linear-gradient(to right, var(--nr-surface) 40%, transparent) left / 2rem 100% no-repeat local',
  'linear-gradient(to left, var(--nr-surface) 40%, transparent) right / 2rem 100% no-repeat local',
  'linear-gradient(to right, var(--nr-border-strong), transparent) left / 0.75rem 100% no-repeat scroll',
  'linear-gradient(to left, var(--nr-border-strong), transparent) right / 0.75rem 100% no-repeat scroll',
].join(', ');

/** A table that scrolls sideways inside its card on a narrow screen, so the page never does. */
function Table({ head: titles, children }: { head: string[]; children: ReactNode }) {
  return (
    // Focusable, so a keyboard can scroll it too.
    <div tabIndex={0} style={{ overflowX: 'auto', minWidth: 0, background: scrollShadows }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr>
            {titles.map((title, i) => (
              <th key={title} scope="col" style={i === 0 ? { ...head, ...first } : head}>
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Numbers({ values, format }: { values: number[]; format: (n: number) => string }) {
  return values.map((v, i) => (
    <td key={i} style={cell}>
      {format(v)}
    </td>
  ));
}
