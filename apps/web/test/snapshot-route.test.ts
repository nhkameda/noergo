import type * as Core from '@noergo/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/snapshot/route';

const core = vi.hoisted(() => ({ rateLimit: vi.fn(), snapshot: vi.fn(), userContext: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'user-1', epoch: 0 } }) }));
vi.mock('@noergo/core', async (importOriginal) => ({ ...(await importOriginal<typeof Core>()), ...core }));

describe('GET /api/snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    core.userContext.mockResolvedValue({ workspaceId: 'ws-1' });
    core.snapshot.mockResolvedValue({ seq: 0, inboxLaneId: null, boards: [], lanes: [], notes: [], links: [], layouts: [] });
  });

  it('is counted per person, and refused past the limit before anything is read', async () => {
    core.rateLimit.mockReturnValue({ ok: false, retryAfter: 7 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('7');
    expect(core.rateLimit).toHaveBeenCalledWith('snapshot:user-1', expect.objectContaining({ windowSeconds: 60 }));
    expect(core.snapshot).not.toHaveBeenCalled();
  });

  it('answers under the limit, which leaves room for every load and reset of the app', async () => {
    core.rateLimit.mockReturnValue({ ok: true, remaining: 59 });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(core.snapshot).toHaveBeenCalledWith('ws-1');
    expect(core.rateLimit.mock.calls[0]![1].limit).toBeGreaterThanOrEqual(60);
  });
});
