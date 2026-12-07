import { isSignupRef } from '@noergo/core';

/**
 * Where to go after signing in: a path on this site, or the app. Anything else (another
 * origin, a protocol-relative "//host", a backslash trick) is an open redirect.
 */
export function safeReturnPath(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.length > 2000) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  return value;
}

/** The signup label a visit to the app came with (`/en/app?ref=hero`), or null: anything else is not one. */
export function signupRefOf(query: Record<string, string | string[] | undefined>): string | null {
  return isSignupRef(query.ref) ? query.ref : null;
}

/**
 * Where sign-in brings a signed-out visitor of the app back to: the app, with its signup label
 * and nothing else of the query. There is no cookie for it: the label travels in callbackUrl,
 * through safeReturnPath and the provider's round trip, and the app records it on arrival.
 */
export function appReturnPath(appPath: string, ref: string | null): string {
  return isSignupRef(ref) ? `${appPath}?ref=${ref}` : appPath;
}
