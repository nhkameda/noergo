import { AsyncLocalStorage } from 'node:async_hooks';
import { sessionState, type SessionState } from '@noergo/core';

/**
 * Tells "no session" from "the session could not be checked".
 *
 * Every session read re-checks the account in the database (the jwt callback in auth.ts).
 * Auth.js catches whatever that callback throws and answers as if nobody were signed in,
 * and on /api/auth/session it also clears the cookie. A database that is briefly
 * unreachable would then answer 401 to every request, and the browser takes a 401 for a
 * sign-out. Reads wrapped in `checkedSession` learn that the check failed and throw
 * SessionCheckFailed instead, which the route answers as a 5xx: the browser retries.
 *
 * A real "no session" is untouched: no cookie, a bad token, a blocked or deleted account
 * and a bumped epoch all reach Auth.js as null from sessionState, never as an error.
 */
export class SessionCheckFailed extends Error {
  constructor(cause: unknown) {
    super('the session could not be checked', { cause });
    this.name = 'SessionCheckFailed';
  }
}

interface Read {
  failed: boolean;
  error?: unknown;
}

const reads = new AsyncLocalStorage<Read>();

/** sessionState for the jwt callback: a failure is noted for checkedSession, then thrown on to Auth.js as before. */
export async function checkSessionState(userId: string, epoch: number): Promise<SessionState | null> {
  try {
    return await sessionState(userId, epoch);
  } catch (err) {
    const read = reads.getStore();
    if (read && !read.failed) Object.assign(read, { failed: true, error: err });
    throw err;
  }
}

/** Runs a session read (auth(), or Auth.js's own handler); throws SessionCheckFailed if the check inside it failed. */
export async function checkedSession<T>(read: () => Promise<T>): Promise<T> {
  const state: Read = { failed: false };
  const out = await reads.run(state, read);
  if (state.failed) throw new SessionCheckFailed(state.error);
  return out;
}
