import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApiToken, LIMITS } from '@noergo/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools, newAccount, pools, testDb } from '../../../packages/core/test/fixtures';
import type {} from '../../../packages/core/test/global-setup';

// The server uses core's default pool: point it at the test database. Port 0 is any free port.
if (testDb) process.env.DATABASE_URL = testDb.appUrl;
process.env.AUTH_SECRET ??= 'test-secret-'.padEnd(48, 'x');
process.env.MCP_PORT = '0';
process.env.MCP_HOST = '127.0.0.1';

describe.skipIf(!testDb)('the HTTP server', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    ({ server } = await import('../src/index'));
    if (!server.listening) await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await closePools();
  });

  describe('dynamic client registration', () => {
    const client = { client_name: 'Test agent', redirect_uris: ['https://agent.example.test/callback'] };
    const register = (path: string, ip: string, body: object = client) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify(body) });

    it('limits registrations from one address however the path is spelled', async () => {
      const ip = '198.51.100.7';
      // oidc-provider answers all three spellings as its registration endpoint.
      const spellings = ['/oauth/register', '/oauth/register/', '/oauth/Register'];
      for (let i = 0; i < 20; i++) expect((await register(spellings[i % 3]!, ip)).status).toBe(201);
      for (const path of spellings) expect((await register(path, ip)).status).toBe(429);
    });

    it('caps the size of a registration however the path is spelled', async () => {
      const res = await register('/oauth/register/', '198.51.100.8', { ...client, client_name: 'x'.repeat(40 * 1024) });
      expect(res.status).toBe(413);
    });
  });

  describe('/mcp', () => {
    it('counts each message of a JSON-RPC batch as a call', async () => {
      const a = await newAccount();
      const { token } = await createApiToken(a.userId, { name: 'Batcher', readOnly: false }, pools().app);
      const post = (body: unknown) =>
        fetch(`${base}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26' },
          body: JSON.stringify(body),
        });
      const batch = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: from + i, method: 'tools/list' }));

      // Protocol 2025-03-26 has batches, and they still work...
      const first = await post(batch(1, 100));
      expect(first.status).toBe(200);
      expect(await first.json()).toHaveLength(100);
      // ...but 100 calls of the 120 a minute allows are spent.
      expect(LIMITS.agentCallsPerMinute).toBe(120);
      expect((await post(batch(101, 20))).status).toBe(200);
      expect((await post({ jsonrpc: '2.0', id: 121, method: 'tools/list' })).status).toBe(429);
    });
  });
});
