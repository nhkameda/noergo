import { describe, expect, it } from 'vitest';
import { between, comparePositioned, isPosition, nBetween } from '../src/position';
import { opSchema } from '../src/ops/schema';
import { LIMITS } from '../src/limits';
import { parseWikilinks, renameInBody } from '../src/ops/wikilinks';
import { legalUrls } from '../src/settings';

describe('position', () => {
  it('orders keys bytewise, like the database collation', () => {
    const keys = nBetween(null, null, 50);
    expect([...keys].sort()).toEqual(keys);
    const mid = between(keys[10]!, keys[11]!);
    expect(mid > keys[10]! && mid < keys[11]!).toBe(true);
    expect(isPosition(mid)).toBe(true);
  });

  it('recovers from neighbours that arrive out of order', () => {
    expect(isPosition(between('a1', 'a0'))).toBe(true);
  });

  it('takes only keys the library can place next to, from the client as from itself', () => {
    const id = '0190c2a8-3b1e-7c3a-9d2e-2f1a0b9c8d7e';
    const moved = (position: string) => opSchema.safeParse({ type: 'note.move', id, laneId: id, place: { position } }).success;
    // A bad head, an integer part too short for its head, a trailing zero, the smallest key.
    for (const bad of ['0', 'z', 'a00', 'a', 'b0', 'a0-', `A${'0'.repeat(26)}`, 'a'.repeat(129)]) {
      expect(isPosition(bad), bad).toBe(false);
      expect(moved(bad), bad).toBe(false);
    }
    const made = [...nBetween(null, null, 20), between(null, 'a0'), between(`z${'z'.repeat(26)}`, null)];
    // Long keys: squeezing between the same two neighbours again and again.
    let lo = 'a0';
    let hi = 'a1';
    for (let i = 0; i < 300; i++) [lo, hi] = i % 2 ? [lo, between(lo, hi)] : [between(lo, hi), hi];
    made.push(lo, hi);
    expect(lo.length).toBeGreaterThan(40);
    for (const key of made) {
      expect(isPosition(key), key).toBe(true);
      expect(moved(key), key).toBe(true);
    }
  });

  it('refuses to place next to a bad key with a domain error, never a plain one', () => {
    for (const [before, after] of [['z', null], [null, '0'], ['a00', 'a1'], ['a0', 'b0']] as const) {
      expect(() => between(before, after)).toThrow(expect.objectContaining({ name: 'DomainError', code: 'invalid' }));
    }
    expect(() => nBetween('z', null, 3)).toThrow(expect.objectContaining({ code: 'invalid' }));
  });

  it('breaks ties by id so every client agrees', () => {
    const a = { position: 'a0', id: 'b' };
    const b = { position: 'a0', id: 'a' };
    expect([a, b].sort(comparePositioned).map((x) => x.id)).toEqual(['a', 'b']);
  });
});

describe('op schema', () => {
  const id = '0190c2a8-3b1e-7c3a-9d2e-2f1a0b9c8d7e';

  it('normalises tags', () => {
    const op = opSchema.parse({ type: 'note.create', id, laneId: id, title: ' x ', tags: ['#Ideia', 'ideia'] });
    expect(op.type === 'note.create' && op.tags).toEqual(['ideia', 'ideia']);
    expect(op.type === 'note.create' && op.title).toBe('x');
  });

  it('rejects scriptable links', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x']) {
      expect(opSchema.safeParse({ type: 'note.create', id, laneId: id, title: 'x', url }).success).toBe(false);
    }
    expect(opSchema.safeParse({ type: 'note.create', id, laneId: id, title: 'x', url: 'https://noergo.com' }).success).toBe(true);
  });

  it('takes only an http(s) address as a thought’s website', () => {
    for (const url of ['javascript:alert(1)', 'mailto:a@noergo.com', 'data:text/html,x', 'noergo.com', '/relative']) {
      expect(opSchema.safeParse({ type: 'lane.update', id, url }).success).toBe(false);
      expect(opSchema.safeParse({ type: 'lane.create', id, boardId: id, title: 'x', url }).success).toBe(false);
    }
    const op = opSchema.parse({ type: 'lane.update', id, url: ' https://noergo.com/ ' });
    expect(op.type === 'lane.update' && op.url).toBe('https://noergo.com/');
    expect(opSchema.safeParse({ type: 'lane.update', id, url: null }).success).toBe(true);
  });

  it('trims a thought’s description and caps its length', () => {
    const op = opSchema.parse({ type: 'lane.update', id, description: '  Clients we call  \n' });
    expect(op.type === 'lane.update' && op.description).toBe('Clients we call');
    expect(opSchema.safeParse({ type: 'lane.update', id, description: 'x'.repeat(LIMITS.laneDescription) }).success).toBe(true);
    expect(opSchema.safeParse({ type: 'lane.update', id, description: 'x'.repeat(LIMITS.laneDescription + 1) }).success).toBe(false);
    expect(opSchema.safeParse({ type: 'lane.create', id, boardId: id, title: 'x', description: 'x'.repeat(LIMITS.laneDescription + 1) }).success).toBe(false);
    expect(opSchema.safeParse({ type: 'lane.update', id, description: null }).success).toBe(false);
  });

  it('takes one emoji or a noergo icon name as a board’s icon, and nothing else', () => {
    for (const icon of ['🚀', '❤️', '👨‍👩‍👧‍👦', '🇧🇷', '1️⃣', '🧑🏽‍💻', 'home', 'leaf']) {
      expect(opSchema.safeParse({ type: 'board.update', id, icon }).success, icon).toBe(true);
    }
    // "❤" without its variation selector is text, "1" is a digit, two emoji are two.
    for (const icon of ['❤', '1', '🚀🚀', 'Home', 'rocket', '', '<img src=x>', '🚀 Sales', 'a'.repeat(40)]) {
      expect(opSchema.safeParse({ type: 'board.update', id, icon }).success, icon).toBe(false);
      expect(opSchema.safeParse({ type: 'board.create', id, title: 'x', icon }).success, icon).toBe(false);
    }
    expect(opSchema.safeParse({ type: 'board.update', id, icon: null }).success).toBe(true);
    expect(opSchema.safeParse({ type: 'board.update', id, background: '#AABBCC' }).success).toBe(false);
    expect(opSchema.safeParse({ type: 'board.update', id, background: 'red' }).success).toBe(false);
    expect(opSchema.safeParse({ type: 'board.update', id, background: '#7c3aed' }).success).toBe(true);
  });

  it('rejects unknown link style keys and bad positions', () => {
    expect(opSchema.safeParse({ type: 'link.update', id, style: { onclick: 'x' } }).success).toBe(false);
    expect(opSchema.safeParse({ type: 'note.move', id, laneId: id, place: { position: "a0'; --" } }).success).toBe(false);
  });
});

describe('wikilinks', () => {
  it('parses titles, aliases and ids, once each, outside code', () => {
    const body = 'See [[Plano]] and [[plano|o plano]], [[note:0190C2A8-3B1E-7C3A-9D2E-2F1A0B9C8D7E]].\n`[[Not a link]]`\n```\n[[Neither]]\n```';
    expect(parseWikilinks(body)).toEqual([{ title: 'Plano' }, { id: '0190c2a8-3b1e-7c3a-9d2e-2f1a0b9c8d7e' }]);
  });

  it('renames links but keeps aliases and code', () => {
    const body = '[[Plano]] [[plano|alias]] [[Planos]] `[[Plano]]`';
    expect(renameInBody(body, 'Plano', 'Roteiro')).toBe('[[Roteiro]] [[Roteiro|alias]] [[Planos]] `[[Plano]]`');
  });
});

describe('legal URLs of an instance', () => {
  it('are absent until the operator sets them', () => {
    expect(legalUrls({})).toEqual({ privacy: null, terms: null });
    expect(legalUrls({ NOERGO_PRIVACY_URL: '  ', NOERGO_TERMS_URL: '' })).toEqual({ privacy: null, terms: null });
  });

  it('are read as given', () => {
    expect(legalUrls({ NOERGO_PRIVACY_URL: 'https://notes.example.com/privacy', NOERGO_TERMS_URL: ' https://notes.example.com/terms ' })).toEqual({
      privacy: 'https://notes.example.com/privacy',
      terms: 'https://notes.example.com/terms',
    });
  });

  it('refuse anything that is not an http(s) URL, since the value becomes a link', () => {
    expect(() => legalUrls({ NOERGO_PRIVACY_URL: 'javascript:alert(1)' })).toThrow(/NOERGO_PRIVACY_URL/);
    expect(() => legalUrls({ NOERGO_TERMS_URL: '/terms' })).toThrow(/NOERGO_TERMS_URL/);
    expect(() => legalUrls({ NOERGO_TERMS_URL: 'data:text/html,hi' })).toThrow(/NOERGO_TERMS_URL/);
  });
});
