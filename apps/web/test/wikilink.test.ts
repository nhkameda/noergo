import { describe, expect, it } from 'vitest';
import { NOTE_HREF, noteTitle, withWikilinks } from '@/components/workspace/wikilink';

/** The href withWikilinks gives `[[title]]`. */
const hrefOf = (body: string) => /\]\(<([^>]*)>\)/.exec(withWikilinks(body))?.[1];

describe('links to notes in a body', () => {
  it('a [[wikilink]] becomes a link that names its note, whatever the title holds', () => {
    for (const title of ['Quick capture', 'Café & 想法', '100% done', 'a/b?c#d']) {
      const href = hrefOf(`see [[${title}]]`);
      expect(href?.startsWith(NOTE_HREF)).toBe(true);
      expect(noteTitle(href!)).toBe(title);
    }
    expect(withWikilinks('[[Plan|the plan]]')).toBe(`[the plan](<${NOTE_HREF}Plan>)`);
    // Code keeps its brackets.
    expect(withWikilinks('`[[not a link]]`')).toBe('`[[not a link]]`');
  });

  it('a note link written by hand that does not decode names no note, and never throws', () => {
    for (const bad of ['%E0', '%zz', '%E0%A4', 'ok%', '%C0%AF']) expect(noteTitle(NOTE_HREF + bad)).toBeNull();
    expect(noteTitle('https://example.com/')).toBeNull();
    expect(noteTitle(`${NOTE_HREF}Quick%20capture`)).toBe('Quick capture');
  });

  it('a [[title]] that cannot be encoded stays as written', () => {
    const lone = '[[half \uD800 a pair]]';
    expect(() => withWikilinks(lone)).not.toThrow();
    expect(withWikilinks(lone)).toBe(lone);
  });
});
