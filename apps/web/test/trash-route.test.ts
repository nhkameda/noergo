import type * as Core from '@noergo/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/trash/route';

const core = vi.hoisted(() => ({ rateLimit: vi.fn(), listTrash: vi.fn(), userContext: vi.fn() }));
const session = vi.hoisted(() => ({ current: null as { user: { id: string; epoch: number } } | null }));
vi.mock('@/auth', () => ({ auth: async () => session.current }));
vi.mock('@noergo/core', async (importOriginal) => ({ ...(await importOriginal<typeof Core>()), ...core }));

describe('GET /api/trash', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.current = { user: { id: 'user-1', epoch: 0 } };
    core.rateLimit.mockReturnValue({ ok: true, remaining: 59 });
    core.userContext.mockResolvedValue({ workspaceId: 'ws-1' });
    core.listTrash.mockResolvedValue({ items: [], more: false });
  });

  it('answers 401 signed out, as every other route, and reads nothing', async () => {
    session.current = null;
    const res = await GET();
    expect(res.status).toBe(401);
    expect(core.listTrash).not.toHaveBeenCalled();
  });

  it('is counted per person, and refused past the limit before anything is read', async () => {
    core.rateLimit.mockReturnValue({ ok: false, retryAfter: 7 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('7');
    expect(core.rateLimit).toHaveBeenCalledWith('trash:user-1', expect.objectContaining({ windowSeconds: 60 }));
    expect(core.listTrash).not.toHaveBeenCalled();
  });

  it('lists only the workspace of the session, never cached', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(core.userContext).toHaveBeenCalledWith('user-1');
    expect(core.listTrash).toHaveBeenCalledWith('ws-1', { viewerId: 'user-1' });
    expect(await res.json()).toEqual({ items: [], more: false });
  });
});
