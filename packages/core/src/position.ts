import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import { DomainError } from './errors';

/**
 * Order inside a list is a fractional-index string. Moving an item writes one row, and
 * two concurrent inserts between the same neighbours produce the same key — ties are
 * broken by id, so every client still sees the same order.
 *
 * Keys are compared bytewise. The database uses the builtin C.UTF-8 locale for exactly
 * this reason; JavaScript string comparison already is bytewise for these characters.
 */
const KEY = /^[0-9A-Za-z]{1,128}$/;

/**
 * A short base-62 string that fractional-indexing takes as a key (a valid head, an integer
 * part of the length it says, no trailing zero). The library itself decides, so the two
 * cannot drift: a key it refuses, once stored, makes every placement next to it throw.
 */
export function isPosition(v: unknown): v is string {
  if (typeof v !== 'string' || !KEY.test(v)) return false;
  try {
    generateKeyBetween(v, null);
    return true;
  } catch {
    return false;
  }
}

/** The library throws a plain Error on a bad neighbour; one bad op must not fail its batch. */
function placed<T>(make: () => T): T {
  try {
    return make();
  } catch (e) {
    throw new DomainError('invalid', `no position fits there: ${(e as Error).message}`);
  }
}

export function between(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) return placed(() => generateKeyBetween(before, null));
  return placed(() => generateKeyBetween(before, after));
}

export function nBetween(before: string | null, after: string | null, n: number): string[] {
  return placed(() => generateNKeysBetween(before, after, n));
}

export function comparePositioned(a: { position: string; id: string }, b: { position: string; id: string }): number {
  if (a.position < b.position) return -1;
  if (a.position > b.position) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
