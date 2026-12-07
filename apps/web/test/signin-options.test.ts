import { describe, expect, it } from 'vitest';
import { isOn, listedOptions } from '@/lib/signin-options';

const ALL = [
  { id: 'google', name: 'Google' },
  { id: 'microsoft-entra-id', name: 'Microsoft Entra ID' },
  { id: 'oidc', name: 'SSO' },
];

describe('the buttons of the sign-in page', () => {
  it('draws every configured provider unless the generic one is unlisted', () => {
    expect(listedOptions(ALL, { unlisted: false, sso: false })).toEqual(ALL);
    expect(listedOptions(ALL, { unlisted: false, sso: true })).toEqual(ALL);
  });

  it('leaves the unlisted provider out, and brings it back on /signin?sso=1', () => {
    expect(listedOptions(ALL, { unlisted: true, sso: false }).map((o) => o.id)).toEqual(['google', 'microsoft-entra-id']);
    expect(listedOptions(ALL, { unlisted: true, sso: true })).toEqual(ALL);
    // The only provider of an instance can be the unlisted one.
    expect(listedOptions([ALL[2]!], { unlisted: true, sso: false })).toEqual([]);
  });

  it('is switched on by true or 1, and by nothing else', () => {
    for (const on of ['true', '1']) expect(isOn(on), on).toBe(true);
    for (const off of [undefined, '', '0', 'false', 'yes', 'TRUE', ' true']) expect(isOn(off), String(off)).toBe(false);
  });
});
