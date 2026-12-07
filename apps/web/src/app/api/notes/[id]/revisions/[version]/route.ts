import { getRevision, rateLimit, userContext } from '@noergo/core';
import { NextResponse } from 'next/server';
import { apiError, apiFailure, apiUser } from '@/lib/api';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A version is a positive PostgreSQL integer. */
const VERSION = /^[1-9][0-9]{0,9}$/;

/** One earlier version of the signed-in person's idea, whole: title, body and tags. Never through a shared link. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; version: string }> }) {
  const user = await apiUser();
  if (!user) return apiError('unauthenticated', 'sign in first');
  const limited = rateLimit(`revisions:${user.id}`, { limit: 120, windowSeconds: 60 });
  if (!limited.ok) return apiError('rate_limited', 'too many requests', { retryAfter: limited.retryAfter });
  const { id, version } = await params;
  const v = Number(version);
  // Same answer as a version that does not exist.
  if (!UUID.test(id) || !VERSION.test(version) || v > 2_147_483_647) return apiError('not_found', 'version not found');
  try {
    const { workspaceId } = await userContext(user.id);
    return NextResponse.json(await getRevision(workspaceId, id.toLowerCase(), v), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return apiFailure(err, 'GET /api/notes/[id]/revisions/[version]');
  }
}
