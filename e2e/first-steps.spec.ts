import { expect, test, type Page } from '@playwright/test';
import { BASE, connectAgent, rpc, tool } from './agent';
import { freshUser, lane, signIn } from './helpers';

const button = (page: Page) => page.locator('.w-steps__button');
const panel = (page: Page) => page.locator('.w-steps__panel');
const step = (page: Page, title: string) => panel(page).locator('.w-step', { has: page.getByRole('heading', { name: title }) });
const wide = (page: Page) => (page.viewportSize()?.width ?? 0) >= 900;
/** What the button shows of the progress: "1 of 3" beside its label, or "1/3" alone on a phone. */
const shownProgress = (page: Page) => button(page).locator(wide(page) ? '.w-steps__count' : '.w-steps__short');

/** The panel, open: by itself on a wide window the first time, else from its button. */
async function openPanel(page: Page) {
  if (!(await panel(page).isVisible())) await button(page).click();
  await expect(panel(page)).toBeVisible();
}

test('a new account starts at 0 of 3, and the list opens a map and points to the Agents page @mobile', async ({ page }) => {
  await signIn(page, freshUser('steps'), 'en', { layout: 'cards', firstSteps: 'keep' });
  await expect(page.getByRole('button', { name: 'First steps: 0 of 3 done' })).toBeVisible();
  await expect(shownProgress(page)).toBeVisible();
  await expect(shownProgress(page)).toHaveText(wide(page) ? '0 of 3' : '0/3');
  // On a wide window it opens by itself, once; on a phone only the ring and "0/3" show.
  if (wide(page)) {
    await expect(panel(page)).toBeVisible();
    await expect(button(page).locator('.w-steps__label')).toHaveText('First steps');
    await expect(button(page).locator('.w-steps__label')).toBeVisible();
  } else {
    await expect(panel(page)).toBeHidden();
    await expect(button(page).locator('.w-steps__label')).toBeHidden();
    await button(page).click();
  }
  await expect(panel(page).getByRole('heading', { name: 'First steps', level: 2 })).toBeVisible();
  await expect(panel(page).locator('.w-step__title')).toHaveText(['Open a mind map', 'Connect an agent', 'Ask it for ideas']);
  await expect(panel(page).locator('.w-step[data-done]')).toHaveCount(0);

  // Step 2 is a plain link to the Agents page; step 3 offers the prompt to say, with its copy button.
  await expect(step(page, 'Connect an agent').getByRole('link', { name: 'Connect' })).toHaveAttribute('href', '/en/agents');
  await expect(step(page, 'Ask it for ideas')).toContainText('Build a mind map here about a slow trip along the coast.');
  await expect(step(page, 'Ask it for ideas').getByRole('button', { name: 'Copy' })).toBeVisible();

  // Step 1 opens the map of the board's fullest thought, and is done.
  await step(page, 'Open a mind map').getByRole('button', { name: 'Open one' }).click();
  await expect(panel(page)).toBeHidden();
  await expect(page.locator('.w-map__title')).toHaveText('Trip along the coast');
  await expect(page.getByRole('button', { name: 'First steps: 1 of 3 done' })).toBeVisible();
  await expect(shownProgress(page)).toHaveText(wide(page) ? '1 of 3' : '1/3');

  // Remembered on this device; the panel does not open by itself a second time.
  await page.goto('/en/app');
  await expect(page.getByRole('button', { name: 'First steps: 1 of 3 done' })).toBeVisible();
  await expect(page.locator('.w-gallery')).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await openPanel(page);
  await expect(step(page, 'Open a mind map')).toHaveAttribute('data-done', '');
  await expect(step(page, 'Open a mind map').getByRole('button')).toHaveCount(0);
  // Keyboard: Esc closes it and focus is back on its button.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(button(page)).toBeFocused();
});

test('opening a map by oneself marks the first step too', async ({ page }) => {
  await signIn(page, freshUser('mapper'));
  await expect(page.getByRole('button', { name: 'First steps: 0 of 3 done' })).toBeVisible();
  await lane(page, 'Inbox').getByRole('button', { name: 'Map of “Inbox”' }).click();
  await expect(page.locator('.w-map__title')).toHaveText('Inbox');
  await expect(page.getByRole('button', { name: 'First steps: 1 of 3 done' })).toBeVisible();
});

test('an agent that connects and writes marks steps 2 and 3, and the list is gone on the next load', async ({ page, playwright }) => {
  await signIn(page, freshUser('stepper'));
  const agent = await playwright.request.newContext({ baseURL: BASE });
  const { tokens } = await connectAgent(page, agent, 'Steps Agent');
  // Consent alone is not a connection: the client has to come back and use it.
  await page.goto('/en/app');
  await expect(page.getByRole('button', { name: 'First steps: 0 of 3 done' })).toBeVisible();
  expect((await rpc(agent, tokens.access_token, 'tools/list')).status()).toBe(200);
  await page.goto('/en/app');
  await expect(page.getByRole('button', { name: 'First steps: 1 of 3 done' })).toBeVisible();
  await openPanel(page);
  await expect(step(page, 'Connect an agent')).toHaveAttribute('data-done', '');
  await expect(step(page, 'Ask it for ideas')).not.toHaveAttribute('data-done', '');

  // The agent writes while the page is open: step 3 is done at once.
  const boards = (await tool(agent, tokens.access_token, 'list_boards')) as { boards: Array<{ thoughts: Array<{ id: string; title: string }> }> };
  const inbox = boards.boards.flatMap((b) => b.thoughts).find((t) => t.title === 'Inbox')!;
  await tool(agent, tokens.access_token, 'add_notes', { thought_id: inbox.id, ideas: [{ title: 'An idea from the agent' }] });
  await expect(step(page, 'Ask it for ideas')).toHaveAttribute('data-done', '');
  await expect(page.getByRole('button', { name: 'First steps: 2 of 3 done' })).toBeVisible();
  // The list is the person's: none of it wears the agents' colour.
  const colours = await page.locator('.w-steps__arc, .w-step[data-done] .w-step__mark').evaluateAll((els) => els.map((el) => getComputedStyle(el).getPropertyValue('stroke') + getComputedStyle(el).backgroundColor));
  const uva = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--nr-agent-fill').trim());
  expect(colours.join(' ')).not.toContain(uva);

  // Next load: the goal is reached, and the list is not drawn (the first write is marked just after the call answers).
  await expect(async () => {
    await page.goto('/en/app');
    await expect(page.locator('.w-gallery, .w-board').first()).toBeVisible();
    await expect(page.locator('.w-steps')).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await agent.dispose();
});

test('"Hide this list" hides it on this device, across a reload @mobile', async ({ page }) => {
  await signIn(page, freshUser('hider'), 'en', { layout: 'cards', firstSteps: 'keep' });
  await openPanel(page);
  await panel(page).getByRole('button', { name: 'Hide this list' }).click();
  await expect(page.locator('.w-steps')).toHaveCount(0);
  // Focus goes on to the account menu, not to the start of the page.
  await expect(page.getByRole('button', { name: 'Account' })).toBeFocused();
  await page.reload();
  await expect(page.locator('.w-gallery')).toBeVisible();
  await expect(page.locator('.w-steps')).toHaveCount(0);
});

test('a shared page has no first steps, for a visitor or for someone signed in', async ({ page, browser }) => {
  await signIn(page, freshUser('lender'));
  await lane(page, 'Inbox').getByRole('button', { name: 'Thought “Inbox”: more actions' }).click();
  await page.getByRole('button', { name: 'Share…' }).click();
  const share = page.locator('.w-share:popover-open');
  await share.getByRole('button', { name: 'Can view' }).click();
  await share.getByRole('button', { name: 'Create a link to view' }).click();
  const url = await share.getByRole('textbox', { name: 'Link' }).inputValue();
  await page.keyboard.press('Escape');

  const guest = await browser.newContext({ locale: 'en-US' });
  const visitor = await guest.newPage();
  await visitor.goto(url);
  await expect(visitor.locator('.w-map')).toBeVisible();
  await expect(visitor.locator('.w-shared')).toBeVisible();
  await expect(visitor.locator('.w-steps')).toHaveCount(0);
  // Nor does its palette offer to connect an agent.
  await visitor.keyboard.press('Meta+k');
  await visitor.getByRole('combobox', { name: 'Search' }).fill('agent');
  await expect(visitor.getByRole('option', { name: 'Connect an agent', exact: true })).toHaveCount(0);
  await guest.close();

  // The owner, on their own link: the shared page is not their workspace.
  await page.goto(url);
  await expect(page.locator('.w-map')).toBeVisible();
  await expect(page.locator('.w-shared')).toBeVisible();
  await expect(page.locator('.w-steps')).toHaveCount(0);
});
