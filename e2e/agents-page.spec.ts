import { expect, test } from '@playwright/test';

const BASE = `http://localhost:${process.env.E2E_WEB_PORT ?? 3141}`;
const SERVER = `${BASE}/mcp`;

test('the public Agents page gives each assistant a way in, built for this instance @mobile', async ({ page }) => {
  await page.goto('/en/agents');
  const cards = page.getByRole('article');
  await expect(cards.getByRole('heading', { level: 3 })).toHaveText([
    'Claude',
    'Grok',
    'ChatGPT',
    'Claude Code',
    'Grok Build (formerly Cursor)',
    'VS Code (GitHub Copilot)',
    'Antigravity CLI',
    'Gemini',
    'Any other MCP client',
  ]);
  await expect(page.getByText('what each vendor documented on December 7, 2026.')).toBeVisible();

  // Claude's dialog opens with this instance's address, percent-encoded, in a new tab.
  const claude = page.getByRole('article', { name: 'Claude', exact: true }).getByRole('link', { name: 'Add to Claude' });
  const href = (await claude.getAttribute('href'))!;
  expect(href.startsWith('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=noergo&')).toBe(true);
  expect(href).toContain(`connectorUrl=${encodeURIComponent(SERVER)}`);
  await expect(claude).toHaveAttribute('target', '_blank');
  await expect(claude).toHaveAttribute('rel', 'noreferrer');

  // Grok Build's config is base64 of the server entry; a custom scheme stays a plain anchor.
  const build = page.getByRole('article', { name: 'Grok Build (formerly Cursor)' }).getByRole('link', { name: 'Add to Grok Build' });
  const config = new URL((await build.getAttribute('href'))!).searchParams.get('config')!;
  expect(JSON.parse(Buffer.from(config, 'base64').toString('utf8'))).toEqual({ url: SERVER });
  expect(await build.getAttribute('target')).toBeNull();

  await expect(page.getByRole('article', { name: 'Claude Code' }).getByText(`claude mcp add --transport http noergo ${SERVER}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

  // Long commands wrap inside their box: nothing pushes the page sideways on a phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('the date on the cards is written the way each language writes it', async ({ page }) => {
  await page.goto('/pt/agents');
  await expect(page.getByText('documentou em 7 de dezembro de 2026.')).toBeVisible();
  expect(await page.getByRole('link', { name: 'Adicionar ao Claude' }).getAttribute('href')).toContain(`connectorUrl=${encodeURIComponent(SERVER)}`);
  await page.goto('/zh/agents');
  await expect(page.getByText('依据的是各厂商在2026年12月7日的文档说明。')).toBeVisible();
});

test('a copy button puts the command, or the words to say, on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/en/agents');
  const code = page.getByRole('article', { name: 'Claude Code' });
  await code.getByRole('button', { name: 'Copy' }).click();
  await expect(code.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`claude mcp add --transport http noergo ${SERVER}`);

  const ask = page.getByRole('listitem').filter({ hasText: 'What have I written in noergo about the coast trip?' });
  await ask.getByRole('button', { name: 'Copy' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('What have I written in noergo about the coast trip?');
});
