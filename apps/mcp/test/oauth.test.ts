import type Provider from 'oidc-provider';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePools, testDb } from '../../../packages/core/test/fixtures';
import type {} from '../../../packages/core/test/global-setup';

// Client.find asks the adapter first: point core's default pool at the test database.
if (testDb) process.env.DATABASE_URL = testDb.appUrl;
process.env.AUTH_SECRET ??= 'test-secret-'.padEnd(48, 'x');

/** ChatGPT's Client ID Metadata Document as https://chatgpt.com/oauth/client.json served it on 2026-11-12. */
const CHATGPT = {
  client_id: 'https://chatgpt.com/oauth/client.json',
  client_uri: 'https://chatgpt.com/',
  redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
  response_types: ['code'],
  client_name: 'ChatGPT',
  logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
  token_endpoint_auth_signing_alg: 'RS256',
  jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
};

/** VS Code's document as https://vscode.dev/oauth/client-metadata.json served it on 2026-12-07. */
const VSCODE = {
  client_name: 'Visual Studio Code',
  logo_uri: 'https://code.visualstudio.com/assets/branding/code-stable.png',
  grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
  application_type: 'native',
  client_id: 'https://vscode.dev/oauth/client-metadata.json',
  client_uri: 'https://vscode.dev/product',
  redirect_uris: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
};

/** The documents the stubbed network serves, by URL. */
const documents = new Map<string, object>([
  [CHATGPT.client_id, CHATGPT],
  [VSCODE.client_id, VSCODE],
  // A client that can only sign its token requests: nothing here verifies them.
  ['https://chatgpt.com/oauth/signed-only.json', { ...CHATGPT, client_id: 'https://chatgpt.com/oauth/signed-only.json', token_endpoint_auth_methods_supported: ['private_key_jwt'] }],
  // A public client that predates the choices list, as Claude's documents do.
  ['https://claude.ai/oauth/client.json', { client_id: 'https://claude.ai/oauth/client.json', client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }],
]);

describe.skipIf(!testDb)('OAuth clients identified by a metadata document', () => {
  let provider: Provider;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const doc = documents.get(String(url));
      return doc ? Response.json(doc) : new Response('not found', { status: 404 });
    });
    const { createProvider } = await import('../src/oauth/provider');
    provider = createProvider();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await closePools();
  });

  it('ChatGPT, which prefers private_key_jwt, becomes a public client with PKCE', async () => {
    const client = await provider.Client.find(CHATGPT.client_id);
    expect(client).toBeDefined();
    expect(client!.metadata()).toMatchObject({
      client_id: CHATGPT.client_id,
      client_name: 'ChatGPT',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: CHATGPT.redirect_uris,
    });
    expect(client!.metadata()).not.toHaveProperty('token_endpoint_auth_signing_alg');
    // The refresh_token grant is what issueRefreshToken looks at (CLAUDE.md, Agents).
    expect(client!.grantTypeAllowed('refresh_token')).toBe(true);
  });

  it('a client whose only method is one this server does not accept is still refused', async () => {
    // oidc-provider 9.15 answers a metadata document it cannot accept with invalid_client
    // (and no redirect back to the client), where it used to say invalid_client_metadata.
    await expect(provider.Client.find('https://chatgpt.com/oauth/signed-only.json')).rejects.toMatchObject({ error: 'invalid_client' });
  });

  it('VS Code, a native client that lists a grant this server has not, connects with the two it has', async () => {
    const client = await provider.Client.find(VSCODE.client_id);
    expect(client!.metadata()).toMatchObject({
      client_name: 'Visual Studio Code',
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: VSCODE.redirect_uris,
    });
  });

  it('a document on a host that is not listed is not fetched', async () => {
    documents.set('https://elsewhere.example/client.json', { ...VSCODE, client_id: 'https://elsewhere.example/client.json' });
    await expect(provider.Client.find('https://elsewhere.example/client.json').then((c) => c ?? null, () => null)).resolves.toBeNull();
  });

  it('a document with only the singular method keeps working', async () => {
    const client = await provider.Client.find('https://claude.ai/oauth/client.json');
    expect(client!.metadata()).toMatchObject({ client_name: 'Claude', token_endpoint_auth_method: 'none' });
  });
});
