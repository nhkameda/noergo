import type { Locale } from '@noergo/i18n';
import type { Metadata } from 'next';

const OG_LOCALE: Record<Locale, string> = { en: 'en_US', 'pt-BR': 'pt_BR', 'zh-CN': 'zh_CN' };

/**
 * The card a pasted link becomes (Open Graph and its Twitter twin). A page that sets its
 * own `openGraph` replaces the layout's whole object, image included, so every page that
 * wants its own title goes through here. The image is a file in public/og, one per
 * language (drawn from brand/social/og.html): a generated image route would be prerendered,
 * and pages here render per request (the CSP nonce).
 */
export function social(locale: Locale, text: { title: string; description: string; alt: string }): Pick<Metadata, 'openGraph' | 'twitter'> {
  const image = { url: `/og/${locale}.png`, width: 1200, height: 630, alt: text.alt };
  return {
    openGraph: { type: 'website', siteName: 'noergo', locale: OG_LOCALE[locale], title: text.title, description: text.description, images: [image] },
    twitter: { card: 'summary_large_image', title: text.title, description: text.description, images: [image] },
  };
}
