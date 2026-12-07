import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { routing } from '@/i18n/routing';
import { cspNonce } from '@/lib/csp';
import { PUBLIC_URL } from '@/lib/env';
import { social } from '@/lib/metadata';
import '../globals.css';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return {
    title: t('title'),
    description: t('description'),
    metadataBase: new URL(PUBLIC_URL),
    icons: { icon: '/favicon.svg', apple: '/apple-touch-icon.png' },
    ...(hasLocale(routing.locales, locale) ? social(locale, { title: t('title'), description: t('description'), alt: t('ogAlt') }) : {}),
  };
}

export default async function LocaleLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  await cspNonce();
  return (
    <html lang={locale}>
      <body className="nr-base">
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
