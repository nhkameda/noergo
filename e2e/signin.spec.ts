import { expect, test } from '@playwright/test';

// The instance under test publishes a privacy notice and terms (playwright.config.ts) and is
// invite-only (SIGNUP=allowlist).
const PRIVACY = 'https://notes.example.com/privacy';
const TERMS = 'https://notes.example.com/terms';

test('the sign-in page says what noergo is, who may join, and links to the legal pages', async ({ page }) => {
  await page.goto('/en/signin');
  await expect(page).toHaveTitle('Sign in · noergo');
  await expect(page.getByRole('heading', { name: 'Sign in to noergo' })).toBeVisible();
  await expect(page.getByText('The whiteboard for your AI agents.')).toBeVisible();
  await expect(page.getByText('This instance is invite-only')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Terms', exact: true })).toHaveAttribute('href', TERMS);
  await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', PRIVACY);
  await expect(page.getByRole('link', { name: 'noergo, home' })).toHaveAttribute('href', '/en');

  // A door, not a page for search results; the card of a pasted link is the instance's own.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow');
  const image = await page.locator('meta[property="og:image"]').getAttribute('content');
  expect(image).toMatch(/\/og\/en\.png$/);
  expect((await page.request.get(new URL(image!).pathname)).status()).toBe(200);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'noergo · The whiteboard for your AI agents');
});

test('changing language on the sign-in page keeps where the person was going, query included', async ({ page }) => {
  await page.goto(`/pt/signin?callbackUrl=${encodeURIComponent('/pt/app?ref=hero')}`);
  await expect(page.getByRole('heading', { name: 'Entrar no noergo' })).toBeVisible();
  const english = page.getByRole('navigation', { name: 'Idioma' }).getByRole('link', { name: 'English' });
  await expect(english).toHaveAttribute('href', `/en/signin?callbackUrl=${encodeURIComponent('/en/app?ref=hero')}`);
  // Another destination (an agent's consent page) is kept as it is.
  await page.goto(`/pt/signin?callbackUrl=${encodeURIComponent('/pt/agents')}`);
  await expect(page.getByRole('navigation', { name: 'Idioma' }).getByRole('link', { name: 'English' })).toHaveAttribute('href', `/en/signin?callbackUrl=${encodeURIComponent('/pt/agents')}`);
});

test('a provider is drawn with or without ?sso=1 unless the instance unlists it, and the language links keep the mark', async ({ page }) => {
  // This instance lists its provider (no AUTH_OIDC_UNLISTED): the button is there both ways.
  await page.goto('/en/signin');
  await expect(page.getByRole('button', { name: 'Continue with Test IdP' })).toBeVisible();
  await page.goto('/en/signin?sso=1');
  await expect(page.getByRole('button', { name: 'Continue with Test IdP' })).toBeVisible();
  const portuguese = page.getByRole('navigation', { name: 'Language' }).getByRole('link', { name: 'Português' });
  await expect(portuguese).toHaveAttribute('href', `/pt/signin?callbackUrl=${encodeURIComponent('/pt/app')}&sso=1`);
});

test('the OAuth metadata announces the documentation, the privacy notice and the terms', async ({ request }) => {
  const as = await (await request.get('/.well-known/oauth-authorization-server')).json();
  expect(as).toMatchObject({ op_policy_uri: PRIVACY, op_tos_uri: TERMS });
  expect(as.service_documentation).toMatch(/\/agents$/);
  const prm = await (await request.get('/.well-known/oauth-protected-resource/mcp')).json();
  expect(prm).toMatchObject({ resource_policy_uri: PRIVACY, resource_tos_uri: TERMS });
});

test('robots.txt keeps crawlers out of the app, the API and the OAuth routes', async ({ request }) => {
  const res = await request.get('/robots.txt');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/plain');
  const body = await res.text();
  for (const line of ['User-agent: *', 'Disallow: /api/', 'Disallow: /oauth/', 'Disallow: /mcp', 'Disallow: /*/app', 'Disallow: /*/admin']) expect(body).toContain(line);
  expect(body).not.toContain('Disallow: /\n');
});
