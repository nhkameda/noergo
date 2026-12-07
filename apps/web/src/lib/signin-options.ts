import type { SignInOption } from '@/auth';

/** `true` or `1`: how a setting is switched on. */
export const isOn = (value: string | undefined): boolean => value === 'true' || value === '1';

/**
 * The buttons the sign-in page draws. With AUTH_OIDC_UNLISTED the generic OpenID Connect
 * provider keeps working but has no button, unless the page is opened as /signin?sso=1.
 * It is for a provider few people use (a company's own directory, a test account for whoever
 * reviews the instance). It tidies the page and hides nothing: whoever knows the provider is
 * there signs in through it, under the same signup policy as everyone else.
 */
export function listedOptions(options: readonly SignInOption[], { unlisted, sso }: { unlisted: boolean; sso: boolean }): SignInOption[] {
  return unlisted && !sso ? options.filter((o) => o.id !== 'oidc') : [...options];
}
