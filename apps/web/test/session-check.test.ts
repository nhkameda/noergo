import type * as Core from '@noergo/core';
import { encode } from 'next-auth/jwt';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as sessionRoute } from '@/app/api/auth/[...nextauth]/route';
import { POST as opsRoute } from '@/app/api/ops/route';
import { apiUser } from '@/lib/api';
import { SessionCheckFailed } from '@/lib/session-check';

/**
 * The real auth.ts, next-auth and Auth.js; the users table is one row, or a database that
 * cannot be reached. The real sessionState decides over that row.
 */
const h = vi.hoisted(() => {
  process.env.NOERGO_PUBLIC_URL = 'http://localhost:3999';
  process.env.AUTH_SECRET = 'only-for-this-test-0123456789abcdef';
  type Row = { session_epoch: number; role: 'user' | 'admin'; locale: string; deleted_at: Date | null; blocked_at: Date | null };
  const users: { row: Row | undefined; down: boolean } = { row: undefined, down: false };
  const db = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => {
            if (users.down) throw new Error('connect ECONNREFUSED');
            return users.row;
          },
        }),
      }),
    }),
  };
  return { users, db, cookie: '' };
});

vi.mock('@noergo/core', async (importOriginal) => {
  const core = await importOriginal<typeof Core>();
  return { ...core, sessionState: (id: string, epoch: number) => core.sessionState(id, epoch, h.db as never) };
});
// What auth() reads the cookie from inside a request.
vi.mock('next/headers', () => ({ headers: async () => new Headers({ cookie: h.cookie }) }));

const USER = '00000000-0000-4000-8000-00000000000a';
const COOKIE = 'authjs.session-token';

async function signIn(epoch = 1) {
  h.cookie = `${COOKIE}=${await encode({ token: { sub: USER, uid: USER, epoch }, secret: process.env.AUTH_SECRET!, salt: COOKIE })}`;
}

const sessionRequest = () => new NextRequest('http://localhost:3999/api/auth/session', { headers: { cookie: h.cookie } });
const opsRequest = () => new Request('http://localhost:3999/api/ops', { method: 'POST', body: '{"ops":[]}' });
const clearsCookie = (res: Response) => res.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE}=;`) || (c.startsWith(`${COOKIE}=`) && /max-age=0/i.test(c)));

beforeEach(() => {
  h.users.down = false;
  h.users.row = { session_epoch: 1, role: 'user', locale: 'en', deleted_at: null, blocked_at: null };
  h.cookie = '';
});

describe('a session the database cannot check', () => {
  it('GET /api/auth/session answers 500 and leaves the cookie alone', async () => {
    await signIn();
    h.users.down = true;
    const res = await sessionRoute(sessionRequest());
    expect(res.status).toBe(500);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('an API route fails as an error (Next.js answers 500), never as 401', async () => {
    await signIn();
    h.users.down = true;
    await expect(apiUser()).rejects.toBeInstanceOf(SessionCheckFailed);
    await expect(opsRoute(opsRequest())).rejects.toBeInstanceOf(SessionCheckFailed);
  });
});

describe('every other answer is what it was', () => {
  it('signed in', async () => {
    await signIn();
    const res = await sessionRoute(sessionRequest());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } }).user.id).toBe(USER);
    expect(await apiUser()).toEqual({ id: USER, epoch: 1 });
  });

  it('no session', async () => {
    const res = await sessionRoute(sessionRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
    expect(await apiUser()).toBeNull();
    expect((await opsRoute(opsRequest())).status).toBe(401);
  });

  for (const [what, change] of [
    ['a blocked account', () => void (h.users.row!.blocked_at = new Date())],
    ['an epoch moved on (sign out everywhere)', () => void (h.users.row!.session_epoch = 2)],
    ['a deleted account', () => void (h.users.row = undefined)],
  ] as const) {
    it(what, async () => {
      await signIn();
      change();
      const res = await sessionRoute(sessionRequest());
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
      expect(clearsCookie(res)).toBe(true);
      expect(await apiUser()).toBeNull();
      expect((await opsRoute(opsRequest())).status).toBe(401);
    });
  }
});
