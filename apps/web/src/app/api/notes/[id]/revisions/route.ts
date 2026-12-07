import { listRevisions, rateLimit, userContext } from '@noergo/core';
import { NextResponse } from 'next/server';
import { apiError, apiFailure, apiUser } from '@/lib/api';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The earlier versions of one of the signed-in person's ideas, newest first. Only their own
 * workspace: a shared link has no route to them (/api/shared has none), because its visitors
 * must never read what a text said before the link was made.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await apiUser();
  if (!user) return apiError('unauthenticated', 'sign in first');
  const limited = rateLimit(`revisions:${user.id}`, { limit: 120, windowSeconds: 60 });
  if (!limited.ok) return apiError('rate_limited', 'too many requests', { retryAfter: limited.retryAfter });
  const { id } = await params;
  // Same answer as a note of another workspace: nothing to tell apart.
  if (!UUID.test(id)) return apiError('not_found', 'note not found');
  try {
    const { workspaceId } = await userContext(user.id);
    return NextResponse.json(await listRevisions(workspaceId, id.toLowerCase()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return apiFailure(err, 'GET /api/notes/[id]/revisions');
  }
}
