import { agentAccessAllowed, firstSteps, isAdmin, recordSignupRef, touchSeen } from '@noergo/core';
import type { Locale } from '@noergo/i18n';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { signOut } from '@/auth';
import { Workspace } from '@/components/workspace/Workspace';
import { getPathname } from '@/i18n/navigation';
import { SOURCE_URL } from '@/lib/env';
import { appReturnPath, signupRefOf } from '@/lib/return-path';
import { requireUser } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'app' });
  return { title: t('pageTitle'), robots: { index: false, follow: false } };
}

/** The signed-in workspace. Everything below the session check runs in the browser. */
export default async function AppPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale } = (await params) as { locale: Locale };
  setRequestLocale(locale);
  const appPath = getPathname({ href: '/app', locale });
  const home = getPathname({ href: '/', locale });
  const agents = getPathname({ href: '/agents', locale });
  // The label of the site's link (`?ref=hero`) survives sign-in in callbackUrl; nothing else of the query does.
  const ref = signupRefOf(await searchParams);
  const { userId, role } = await requireUser(appReturnPath(appPath, ref));
  // Usage milestones: neither call throws, and the page does not wait for them.
  void touchSeen(userId);
  if (ref) void recordSignupRef(userId, ref);
  // The "First steps" list: only for an account that may connect agents (firstSteps never throws).
  const [admin, allowed, progress] = await Promise.all([role === 'admin' ? isAdmin(userId) : false, agentAccessAllowed(userId), firstSteps(userId)]);
  const adminHref = admin ? getPathname({ href: '/admin', locale }) : undefined;
  const signInHref = getPathname({ href: { pathname: '/signin', query: { callbackUrl: appPath } }, locale });

  async function signOutAction() {
    'use server';
    await signOut({ redirectTo: home });
  }

  return <Workspace key={userId} userId={userId} signInHref={signInHref} homeHref={home} agentsHref={agents} adminHref={adminHref} sourceUrl={SOURCE_URL} signOut={signOutAction} steps={allowed ? progress : null} />;
}
