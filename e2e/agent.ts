import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

/** An MCP client, as the tests play one: e2e/agents.spec.ts, e2e/first-steps.spec.ts. */

export const BASE = `http://localhost:${process.env.E2E_WEB_PORT ?? 3141}`;
export const RESOURCE = `${BASE}/mcp`;

let rpcId = 0;
/** One JSON-RPC call to /mcp, the way an agent's backend makes it (no cookies, no Origin). */
export async function rpc(agent: APIRequestContext, bearer: string, method: string, params: Record<string, unknown> = {}) {
  return agent.post('/mcp', {
    headers: { authorization: `Bearer ${bearer}`, accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: ++rpcId, method, params },
  });
}

export async function tool(agent: APIRequestContext, bearer: string, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(agent, bearer, 'tools/call', { name, arguments: args });
  expect(res.status(), await res.text()).toBe(200);
  const { result } = (await res.json()) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  return result.structuredContent;
}

/** The loopback listener a desktop agent opens for the answer, on a port of its choosing. */
export async function loopback() {
  let answered!: (url: URL) => void;
  const answer = new Promise<URL>((resolve) => (answered = resolve));
  const server = createServer((req, res) => {
    answered(new URL(req.url ?? '/', 'http://127.0.0.1'));
    res.end('back at the agent');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { redirect: `http://127.0.0.1:${port}/callback`, host: `127.0.0.1:${port}`, answer, close: () => server.close() };
}

export type Tokens = { access_token: string; refresh_token: string; scope: string; token_type: string };

/**
 * What an MCP client does to connect: register (DCR, loopback only, so any port of it
 * matches), send the person to authorize, and trade the code for tokens. The person answers
 * on the consent page, in the browser where they are signed in.
 */
export async function connectAgent(page: Page, agent: APIRequestContext, name: string, { readOnly = false, scope = 'notes:read notes:write' } = {}) {
  const reg = await agent.post('/oauth/register', {
    data: { client_name: name, redirect_uris: ['http://127.0.0.1/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
  });
  expect(reg.status(), await reg.text()).toBe(201);
  const client = (await reg.json()) as { client_id: string; application_type: string; client_id_issued_at: number };
  expect(client.client_id).toMatch(/^dcr_/);
  expect(client.application_type).toBe('native');
  // The worker drops unused clients by this date (apps/worker, oauth-unused-clients).
  expect(typeof client.client_id_issued_at).toBe('number');

  const listener = await loopback();
  const { redirect } = listener;
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(8).toString('hex');
  await page.goto(
    `/oauth/authorize?${new URLSearchParams({
      client_id: client.client_id,
      response_type: 'code',
      redirect_uri: redirect,
      scope,
      resource: RESOURCE,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })}`,
  );
  await expect(page.getByRole('heading', { name: `${name} wants to use your noergo` })).toBeVisible();
  await expect(page.getByText('noergo has not verified this app')).toBeVisible();
  await expect(page.getByText(`When you answer, you go back to ${listener.host}.`)).toBeVisible();
  if (readOnly) await page.getByRole('checkbox', { name: /Read only/ }).check();
  await page.getByRole('button', { name: 'Allow' }).click();
  const back = await listener.answer;
  await expect(page.getByText('back at the agent')).toBeVisible();
  listener.close();
  expect(back.searchParams.get('state')).toBe(state);
  const code = back.searchParams.get('code')!;
  expect(code, back.search).toBeTruthy();

  const exchanged = await agent.post('/oauth/token', {
    form: { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier, resource: RESOURCE },
  });
  expect(exchanged.status(), await exchanged.text()).toBe(200);
  const tokens = (await exchanged.json()) as Tokens;
  expect(tokens.token_type).toBe('Bearer');
  expect(tokens.refresh_token).toBeTruthy();
  const refresh = (token: string) => agent.post('/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id } });
  return { tokens, refresh };
}
