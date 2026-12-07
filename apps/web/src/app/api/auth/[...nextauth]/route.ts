import type { NextRequest } from 'next/server';
import { handlers } from '@/auth';
import { apiError } from '@/lib/api';
import { checkedSession, SessionCheckFailed } from '@/lib/session-check';

export const { POST } = handlers;

/**
 * GET /api/auth/session checks the account in the database. When it cannot, Auth.js answers
 * "no session" and clears the cookie; this answers 500 and keeps the cookie, so a database
 * that is briefly down signs nobody out.
 */
export async function GET(req: NextRequest) {
  try {
    return await checkedSession(() => handlers.GET(req));
  } catch (err) {
    // Auth.js has logged the cause already (JWTSessionError, through the logger in auth.ts).
    if (!(err instanceof SessionCheckFailed)) throw err;
    return apiError('internal', 'the session could not be checked');
  }
}
