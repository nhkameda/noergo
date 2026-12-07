import { instanceSettings, legalUrls } from '@noergo/core';
import { languageNames, locales, type Locale } from '@noergo/i18n';
import type { Metadata } from 'next';
import { redirect as redirectTo } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { auth, signIn, signInOptions } from '@/auth';
import { getPathname } from '@/i18n/navigation';
import { SOURCE_URL } from '@/lib/env';
import { safeReturnPath } from '@/lib/return-path';
import { isOn, listedOptions } from '@/lib/signin-options';

const LINK = { color: 'var(--nr-primary)', textUnderlineOffset: '0.2em' } as const;

/** The providers' own marks, as their sign-in guidelines ask: people look for the logo, not the word. */
function GoogleMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function MicrosoftMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
      <path fill="#F25022" d="M1 1h9v9H1z" />
      <path fill="#7FBA00" d="M11 1h9v9h-9z" />
      <path fill="#00A4EF" d="M1 11h9v9H1z" />
      <path fill="#FFB900" d="M11 11h9v9h-9z" />
    </svg>
  );
}

/** Not for search results (it is a door, not a page), but its links are worth following. */
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth' });
  return { title: t('pageTitle'), robots: { index: false, follow: true } };
}

const REASONS = ['account_not_linked', 'email_unverified', 'email_missing', 'signup_closed', 'account_deleted', 'account_blocked', 'cancelled', 'unknown'] as const;
type Reason = (typeof REASONS)[number];

/** Our refusals arrive by name; Auth.js's own errors by class name. */
function reasonOf(error: unknown): Reason | null {
  if (typeof error !== 'string' || !error) return null;
  if ((REASONS as readonly string[]).includes(error)) return error as Reason;
  if (error === 'AccessDenied') return 'cancelled';
  return 'unknown';
}

export default async function SignInPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale } = (await params) as { locale: Locale };
  setRequestLocale(locale);
  const query = await searchParams;
  const appPath = getPathname({ href: '/app', locale });
  const target = safeReturnPath(query.callbackUrl, appPath);

  // Someone signed in already goes on to where they were going. The path is whole as it came,
  // language and all (the agents' consent page has none): next-intl's redirect would put a
  // second one in front, and /en/en/app is nobody's page.
  if ((await auth())?.user?.id) redirectTo(target);

  const t = await getTranslations('auth');
  const tNav = await getTranslations('nav');
  const tFooter = await getTranslations('footer');
  // Another language keeps where the person was going; the app itself follows the language,
  // and keeps its query (where the visit came from).
  const q = target.indexOf('?');
  const targetPath = q < 0 ? target : target.slice(0, q);
  const targetQuery = q < 0 ? '' : target.slice(q);
  // A provider kept off the page (AUTH_OIDC_UNLISTED) shows its button on /signin?sso=1.
  const sso = query.sso === '1';
  const signInIn = (l: Locale) =>
    getPathname({
      href: { pathname: '/signin', query: { callbackUrl: targetPath === appPath ? getPathname({ href: '/app', locale: l }) + targetQuery : target, ...(sso ? { sso: '1' } : {}) } },
      locale: l,
    });
  const reason = reasonOf(query.error);
  const configured = signInOptions();
  const options = listedOptions(configured, { unlisted: isOn(process.env.AUTH_OIDC_UNLISTED), sso });
  const open = (await instanceSettings()).signup === 'open';
  const legal = legalUrls();
  const link = (href: string) => (chunks: React.ReactNode) => (
    <a href={href} style={LINK}>
      {chunks}
    </a>
  );

  return (
    <main className="nr-tela" style={{ display: 'grid', placeItems: 'center', alignContent: 'center', gap: '1.5rem', minHeight: '100vh', padding: '2rem' }}>
      <section className="nr-card" style={{ display: 'grid', gap: '1rem', width: 'min(100%, 24rem)', padding: '2rem' }}>
        <a href={getPathname({ href: '/', locale })} aria-label={t('home')} style={{ justifySelf: 'start', display: 'inline-flex' }}>
          <img src="/favicon.svg" alt="" width={48} height={48} />
        </a>
        <h1 className="nr-h3">{t('title')}</h1>
        <p style={{ color: 'var(--nr-text-muted)' }}>{t('lead')}</p>
        {reason && (
          <p className="nr-aviso" role="alert">
            {t(`errors.${reason}`)}
          </p>
        )}
        {configured.length === 0 && <p className="nr-aviso">{t('notConfigured')}</p>}
        {options.map((o) => (
          <form
            key={o.id}
            action={async () => {
              'use server';
              await signIn(o.id, { redirectTo: target });
            }}
          >
            <button type="submit" className="nr-btn nr-btn--lg" style={{ width: '100%', gap: '0.75rem' }}>
              {o.id === 'google' ? <GoogleMark /> : o.id === 'microsoft-entra-id' ? <MicrosoftMark /> : null}
              {o.id === 'google' ? t('google') : o.id === 'microsoft-entra-id' ? t('microsoft') : t('continueWith', { name: o.name })}
            </button>
          </form>
        ))}
        {options.length > 0 && (
          <p style={{ fontSize: '0.875rem', color: 'var(--nr-text-muted)' }}>
            {open ? t('createsAccount') : t('inviteOnly')}
            {legal.terms && legal.privacy ? <> {t.rich('legal', { terms: link(legal.terms), privacy: link(legal.privacy) })}</> : null}
            {legal.terms && !legal.privacy ? <> {t.rich('legalTerms', { terms: link(legal.terms) })}</> : null}
            {!legal.terms && legal.privacy ? <> {t.rich('legalPrivacy', { privacy: link(legal.privacy) })}</> : null}
          </p>
        )}
        <p style={{ fontSize: '0.875rem', color: 'var(--nr-text-muted)' }}>
          {tFooter('openSource')}{' '}
          <a href={SOURCE_URL} style={LINK}>
            {tNav('sourceCode')}
          </a>
        </p>
      </section>
      {/* Plain <a>: the proxy writes the language cookie only on a real navigation. */}
      <nav className="nr-visoes" aria-label={tNav('language')}>
        {locales.map((l) => (
          <a key={l} href={signInIn(l)} hrefLang={l} lang={l} aria-current={l === locale ? 'page' : undefined}>
            {languageNames[l]}
          </a>
        ))}
      </nav>
    </main>
  );
}
