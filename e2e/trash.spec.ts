import { expect, test, type Locator, type Page } from '@playwright/test';
import { BASE, connectAgent, tool } from './agent';
import { capture, card, freshUser, lane, secondTab, settled, signIn } from './helpers';

const trashPanel = (page: Page) => page.getByRole('dialog', { name: 'Trash' });
const row = (panel: Locator, title: string) => panel.getByRole('listitem').filter({ hasText: title });

async function openTrashFromMenu(page: Page) {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Trash' }).click();
  await expect(trashPanel(page)).toBeVisible();
}

async function addNote(page: Page, thought: string, text: string) {
  await lane(page, thought).getByRole('button', { name: 'New note' }).click();
  const input = lane(page, thought).getByRole('textbox', { name: 'New note' });
  await input.fill(text);
  await input.press('Enter');
  await expect(card(page, text)).toBeVisible();
}

async function deleteNote(page: Page, title: string) {
  await card(page, title).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete note' }).click();
  await expect(card(page, title)).toHaveCount(0);
}

test('an idea deleted and reloaded away comes back from the trash, here and in another tab @mobile', async ({ page, context }) => {
  await signIn(page, freshUser('lixo'));
  await capture(page, 'Buy oat milk');
  await expect(card(page, 'Buy oat milk')).toBeVisible();
  await deleteNote(page, 'Buy oat milk');
  await settled(page);
  // Undo no longer holds it after a reload: only the trash does.
  await page.reload();
  await expect(page.locator('.w-board')).toBeVisible();
  await expect(card(page, 'Buy oat milk')).toHaveCount(0);
  const other = await secondTab(context, '/en/app');

  await openTrashFromMenu(page);
  const panel = trashPanel(page);
  const item = row(panel, 'Buy oat milk');
  await expect(item).toContainText('Idea');
  await expect(item).toContainText('In Inbox, on My projects');
  await expect(item).toContainText(/Removed by you, /);
  await expect(item).toContainText(/30 days left|29 days left/);
  await item.getByRole('button', { name: 'Restore “Buy oat milk”' }).click();

  await expect(panel.getByRole('status')).toHaveText(/“Buy oat milk” is back in Inbox, on My projects\./);
  await expect(item).toHaveCount(0);
  await expect(panel.getByText(/The trash is empty\./)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: 'Account' })).toBeFocused();

  await expect(lane(page, 'Inbox').locator('.w-card', { hasText: 'Buy oat milk' })).toBeVisible();
  await expect(lane(other, 'Inbox').locator('.w-card', { hasText: 'Buy oat milk' })).toBeVisible();
  // It is an ordinary change: ⌘Z sends it back to the trash.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(card(page, 'Buy oat milk')).toHaveCount(0);
  await expect(card(other, 'Buy oat milk')).toHaveCount(0);
});

test('what an agent archived shows its name in the trash, and the person brings it back @mobile', async ({ page, playwright }, testInfo) => {
  await signIn(page, freshUser('lixa'));
  const agent = await playwright.request.newContext({ baseURL: BASE });
  const { tokens } = await connectAgent(page, agent, 'Grok Test');
  await page.goto('/en/app');
  await expect(card(page, 'Quick capture')).toBeVisible();

  const found = (await tool(agent, tokens.access_token, 'search', { query: 'Quick capture' })) as { results: Array<{ id: string; title: string }> };
  const id = found.results.find((r) => r.title === 'Quick capture')!.id;
  await tool(agent, tokens.access_token, 'archive_note', { note_id: id });
  // Live: it leaves the board without a reload.
  await expect(card(page, 'Quick capture')).toHaveCount(0);

  // From the command palette this time.
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill('trash');
  await page.getByRole('option', { name: /Trash/ }).click();
  const panel = trashPanel(page);
  await expect(panel).toBeVisible();
  const item = row(panel, 'Quick capture');
  await expect(item).toContainText('In Inbox, on My projects');
  const who = item.locator('.w-trash__who[data-agent]');
  await expect(who).toContainText('Grok Test');
  await expect(item).toContainText(/Removed by G?Grok Test/);
  await page.screenshot({ path: testInfo.outputPath(`trash-${testInfo.project.name}.png`) });

  await item.getByRole('button', { name: 'Restore “Quick capture”' }).click();
  await expect(item).toHaveCount(0);
  await expect(panel.getByRole('status')).toContainText('“Quick capture” is back in Inbox, on My projects.');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect(lane(page, 'Inbox').locator('.w-card', { hasText: 'Quick capture' })).toBeVisible();
  await agent.dispose();
});

test('a shared page offers no trash and never asks for one', async ({ page, browser }) => {
  await signIn(page, freshUser('lixo-link'));
  await page.getByRole('button', { name: 'Board “My projects”: more actions' }).click();
  await page.getByRole('button', { name: 'Share…' }).click();
  const share = page.locator('.w-share:popover-open');
  await share.getByRole('button', { name: 'Can view' }).click();
  await share.getByRole('button', { name: 'Create a link to view' }).click();
  const url = await share.getByRole('textbox', { name: 'Link' }).inputValue();

  const visitor = await (await browser.newContext({ locale: 'en-US' })).newPage();
  const asked: string[] = [];
  visitor.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/trash')) asked.push(r.url());
  });
  await visitor.goto(url);
  await expect(visitor.locator('.w-shared__badge')).toContainText('View only');
  await expect(visitor.getByRole('button', { name: 'Account' })).toHaveCount(0);
  await visitor.keyboard.press('ControlOrMeta+k');
  await visitor.getByRole('combobox', { name: 'Search' }).fill('trash');
  await expect(visitor.getByRole('option', { name: 'Trash' })).toHaveCount(0);
  await expect(visitor.getByRole('dialog', { name: 'Trash' })).toHaveCount(0);
  expect(asked).toEqual([]);
  await visitor.context().close();
});

test('a thought comes back with its ideas, and an idea deleted before it waits for it', async ({ page, context }) => {
  await signIn(page, freshUser('lixeira'));
  await page.getByRole('button', { name: 'New thought' }).click();
  await page.getByRole('textbox', { name: 'Thought name' }).fill('Seeds');
  await page.getByRole('textbox', { name: 'Thought name' }).press('Enter');
  for (const t of ['Tomato', 'Basil', 'Old idea']) await addNote(page, 'Seeds', t);
  // The field stays open for the next idea: close it before opening one.
  await lane(page, 'Seeds').getByRole('textbox', { name: 'New note' }).press('Escape');
  await expect(lane(page, 'Seeds').getByRole('textbox', { name: 'New note' })).toHaveCount(0);
  await deleteNote(page, 'Old idea');
  await lane(page, 'Seeds').getByRole('button', { name: 'Thought “Seeds”: more actions' }).click();
  await page.getByRole('button', { name: 'Delete thought' }).click();
  await expect(lane(page, 'Seeds')).toHaveCount(0);
  await settled(page);
  await page.reload();
  await expect(page.locator('.w-board')).toBeVisible();
  await expect(lane(page, 'Seeds')).toHaveCount(0);
  const other = await secondTab(context, '/en/app');

  await openTrashFromMenu(page);
  const panel = trashPanel(page);
  const thought = panel.locator('li[data-kind="lane"]', { hasText: 'Seeds' });
  const idea = row(panel, 'Old idea');
  await expect(thought).toContainText('Thought');
  await expect(thought).toContainText('On My projects');
  await expect(thought).toContainText('Comes back with 2 ideas');
  await expect(idea).toContainText('Restore its thought first.');
  await expect(idea.getByRole('button', { name: /Restore/ })).toHaveCount(0);

  await thought.getByRole('button', { name: 'Restore “Seeds”' }).click();
  await expect(thought).toHaveCount(0);
  await expect(panel.getByRole('status')).toContainText('“Seeds” is back on My projects.');
  // The thought is back, so its idea can follow.
  await expect(idea).not.toContainText('Restore its thought first.');
  await expect(lane(page, 'Seeds').locator('.w-card')).toHaveCount(2);
  await expect(lane(other, 'Seeds').locator('.w-card')).toHaveCount(2);

  await idea.getByRole('button', { name: 'Restore “Old idea”' }).click();
  await expect(idea).toHaveCount(0);
  await expect(panel.getByRole('status')).toContainText('“Old idea” is back in Seeds, on My projects.');
  await page.keyboard.press('Escape');
  await expect(lane(page, 'Seeds').locator('.w-card', { hasText: 'Old idea' })).toBeVisible();
  await expect(lane(other, 'Seeds').locator('.w-card', { hasText: 'Old idea' })).toBeVisible();
});
