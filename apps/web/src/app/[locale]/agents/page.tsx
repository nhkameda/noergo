import { agentAccessAllowed, listAgentAccess } from '@noergo/core';
import type { Locale } from '@noergo/i18n';
import type { Metadata } from 'next';
import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { auth } from '@/auth';
import { AgentAccess } from '@/components/agents/AgentAccess';
import { Callout } from '@/components/agents/Callout';
import { ClientCard } from '@/components/agents/ClientCard';
import { CopyButton, CopyField } from '@/components/agents/Copy';
import { getPathname } from '@/i18n/navigation';
import {
  antigravityCommand,
  CHATGPT_PLUGINS,
  claudeCodeCommand,
  claudeConnectorLink,
  GEMINI_WEB,
  GROK_CONNECTORS,
  grokBuildLink,
  mcpJson,
  mcpServerUrl,
  vscodeWebLink,
} from '@/lib/agent-links';
import { PUBLIC_URL } from '@/lib/env';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'agents' });
  return { title: t('pageTitle') };
}

/**
 * The day the vendors' documentation was last read for the cards below
 * (docs/mcp-clients.md). Change it together with the texts.
 */
const CHECKED_ON = '2026-12-07T00:00:00Z';

const PROMPTS = ['map', 'sort', 'ask'] as const;

/** How to connect agents (public), and for the signed-in person their connections and tokens. */
export default async function AgentsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = (await params) as { locale: Locale };
  setRequestLocale(locale);
  const t = await getTranslations('agents');
  const format = await getFormatter();
  const url = mcpServerUrl(PUBLIC_URL);
  const here = getPathname({ href: '/agents', locale });
  const app = getPathname({ href: '/app', locale });
  const signIn = getPathname({ href: { pathname: '/signin', query: { callbackUrl: here } }, locale });

  const userId = (await auth())?.user?.id ?? null;
  const [allowed, access] = userId ? await Promise.all([agentAccessAllowed(userId), listAgentAccess(userId)]) : [false, null];

  // Someone with an agent or a token comes back to see or end them: those go first. For
  // everyone else the page starts with how to connect.
  const returning = !!access && (access.connections.length > 0 || access.tokens.length > 0);

  const fact = (client: string, key: 'plans' | 'writes' | 'phone') => ({ label: t(`facts.${key}`), text: t(`clients.${client}.${key}`) });
  const name = (client: string) => ({ id: client, name: t(`clients.${client}.name`), where: t(`clients.${client}.where`) });

  return (
    <main className="nr-tela" style={{ minHeight: '100vh', padding: 'clamp(1.5rem, 4vw, 3rem) 1rem' }}>
      <div style={{ display: 'grid', gap: '2rem', width: 'min(100%, 46rem)', marginInline: 'auto' }}>
        <header style={{ display: 'grid', gap: '0.75rem' }}>
          <a href={userId ? app : getPathname({ href: '/', locale })} style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center', color: 'inherit', textDecoration: 'none' }}>
            <img src="/favicon.svg" alt="" width={28} height={28} />
            <span>{t('backToApp')}</span>
          </a>
          <h1 className="nr-h2">{t('title')}</h1>
          <p className="nr-lead">{t('lead')}</p>
        </header>

        <section className="nr-card" style={{ display: 'grid', gap: '0.75rem', padding: '1.5rem' }}>
          <CopyField id="nr-server-url" label={t('serverUrl')} value={url} />
          {userId && !allowed && <Callout tone="warning">{t('notEnabled')}</Callout>}
        </section>

        {access && returning && <AgentAccess initial={access} canCreate={allowed} />}

        <section style={{ display: 'grid', gap: '1rem' }} aria-labelledby="nr-how">
          <div style={{ display: 'grid', gap: '0.25rem' }}>
            <h2 id="nr-how" className="nr-h3">
              {t('howTitle')}
            </h2>
            <p style={{ margin: 0, fontSize: 'var(--nr-text-sm)', color: 'var(--nr-text-muted)' }}>{t('asOf', { date: format.dateTime(new Date(CHECKED_ON), { dateStyle: 'long' }) })}</p>
          </div>

          <ClientCard
            {...name('claude')}
            action={{ href: claudeConnectorLink(url), label: t('clients.claude.action') }}
            secondary={{ href: claudeConnectorLink(url, { organization: true }), label: t('clients.claude.owner') }}
            steps={t('clients.claude.steps')}
            facts={[fact('claude', 'plans'), fact('claude', 'writes'), fact('claude', 'phone')]}
          />
          <ClientCard
            {...name('grok')}
            action={{ href: GROK_CONNECTORS, label: t('clients.grok.action') }}
            steps={t('clients.grok.steps')}
            facts={[fact('grok', 'plans'), fact('grok', 'writes')]}
          />
          <ClientCard
            {...name('chatgpt')}
            action={{ href: CHATGPT_PLUGINS, label: t('clients.chatgpt.action') }}
            steps={t('clients.chatgpt.steps')}
            facts={[fact('chatgpt', 'plans'), fact('chatgpt', 'writes'), fact('chatgpt', 'phone')]}
          />
          <ClientCard
            {...name('claudeCode')}
            copies={[{ label: t('command'), value: claudeCodeCommand(url) }]}
            steps={t('clients.claudeCode.steps')}
            facts={[fact('claudeCode', 'writes')]}
          />
          <ClientCard
            {...name('grokBuild')}
            action={{ href: grokBuildLink(url), label: t('clients.grokBuild.action') }}
            steps={t('clients.grokBuild.steps')}
            copies={[{ label: t('clients.grokBuild.config'), value: mcpJson(url) }]}
            facts={[fact('grokBuild', 'writes')]}
          />
          <ClientCard {...name('vscode')} action={{ href: vscodeWebLink(url), label: t('clients.vscode.action') }} steps={t('clients.vscode.steps')} />
          <ClientCard {...name('antigravity')} copies={[{ label: t('command'), value: antigravityCommand(url) }]} steps={t('clients.antigravity.steps')} />
          <ClientCard
            {...name('gemini')}
            action={{ href: GEMINI_WEB, label: t('clients.gemini.action') }}
            steps={t('clients.gemini.steps')}
            facts={[fact('gemini', 'plans'), fact('gemini', 'writes'), fact('gemini', 'phone')]}
          />
          <ClientCard {...name('other')} steps={t('clients.other.steps')} />
        </section>

        <section style={{ display: 'grid', gap: '1rem' }} aria-labelledby="nr-prompts">
          <div style={{ display: 'grid', gap: '0.25rem' }}>
            <h2 id="nr-prompts" className="nr-h3">
              {t('promptsTitle')}
            </h2>
            <p style={{ margin: 0, color: 'var(--nr-text-muted)' }}>{t('promptsLead')}</p>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.75rem' }}>
            {PROMPTS.map((p) => (
              <li key={p} className="nr-card" style={{ padding: '1rem 1.25rem 1rem 1.5rem', gap: '0.5rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <p id={`nr-prompt-${p}`} style={{ margin: 0, flex: '1 1 18rem', fontWeight: 'var(--nr-weight-semibold)' }}>
                    {t(`prompts.${p}.text`)}
                  </p>
                  <CopyButton value={t(`prompts.${p}.text`)} describedBy={`nr-prompt-${p}`} />
                </div>
                <p style={{ margin: 0, fontSize: 'var(--nr-text-sm)', color: 'var(--nr-text-muted)' }}>{t(`prompts.${p}.hint`)}</p>
              </li>
            ))}
          </ul>
        </section>

        {access && !returning && <AgentAccess initial={access} canCreate={allowed} />}
        {!access && (
          <section className="nr-card" style={{ display: 'grid', gap: '0.75rem', padding: '1.5rem', justifyItems: 'start' }}>
            <p>{t('signInToManage')}</p>
            <a className="nr-btn nr-btn--primario" href={signIn}>
              {t('signIn')}
            </a>
          </section>
        )}
      </div>
    </main>
  );
}
