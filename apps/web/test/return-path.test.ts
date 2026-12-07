import { describe, expect, it } from 'vitest';
import { appReturnPath, safeReturnPath, signupRefOf } from '@/lib/return-path';

describe('the way back to the app through sign-in', () => {
  it('keeps a valid signup label and drops everything else of the query', () => {
    expect(appReturnPath('/en/app', signupRefOf({ ref: 'hero', utm_source: 'newsletter', callbackUrl: '//evil.example' }))).toBe('/en/app?ref=hero');
    expect(appReturnPath('/pt/app', signupRefOf({ ref: 'pricing_2-b' }))).toBe('/pt/app?ref=pricing_2-b');
    for (const ref of ['Hero', 'https://evil.example/', '/en/app', 'hero&x=1', 'hero#x', '', '-hero', 'a'.repeat(33), ['hero', 'blog'], undefined]) {
      expect(appReturnPath('/en/app', signupRefOf({ ref })), String(ref)).toBe('/en/app');
    }
    expect(appReturnPath('/en/app', signupRefOf({ utm_source: 'x' }))).toBe('/en/app');
    expect(appReturnPath('/en/app', 'Not A Label')).toBe('/en/app');
  });

  it('survives the callbackUrl round trip and the sign-in page check unchanged', () => {
    const back = appReturnPath('/zh/app', 'hero');
    const signIn = new URL(`https://noergo.example/zh/signin?${new URLSearchParams({ callbackUrl: back })}`);
    const callbackUrl = signIn.searchParams.get('callbackUrl');
    expect(callbackUrl).toBe('/zh/app?ref=hero');
    expect(safeReturnPath(callbackUrl, '/zh/app')).toBe('/zh/app?ref=hero');
    expect(signupRefOf(Object.fromEntries(new URL(callbackUrl!, 'https://noergo.example').searchParams))).toBe('hero');
  });

  it('still refuses another origin, with or without a label', () => {
    for (const evil of ['//evil.example/en/app?ref=hero', 'https://evil.example/en/app?ref=hero', '/\\evil.example/en/app?ref=hero', 'javascript:alert(1)//?ref=hero', 'en/app?ref=hero']) {
      expect(safeReturnPath(evil, '/en/app'), evil).toBe('/en/app');
    }
  });
});
