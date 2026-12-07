import { listTrash, rateLimit, userContext } from '@noergo/core';
import { NextResponse } from 'next/server';
import { apiError, apiFailure, apiUser } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * What the signed-in person can still bring back (the Trash panel), newest first and capped.
 * Read only: restoring goes through /api/ops like any other change.
 */
export async function GET() {
  const user = await apiUser();
  if (!user) return apiError('unauthenticated', 'sign in first');
  const limited = rateLimit(`trash:${user.id}`, { limit: 60, windowSeconds: 60 });
  if (!limited.ok) return apiError('rate_limited', 'too many requests', { retryAfter: limited.retryAfter });
  try {
    const { workspaceId } = await userContext(user.id);
    return NextResponse.json(await listTrash(workspaceId, { viewerId: user.id }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return apiFailure(err, 'GET /api/trash');
  }
}
