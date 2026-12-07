import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { BASE, connectAgent, tool } from './agent';
import { capture, card, freshUser, lane, newBoard, settled, signIn } from './helpers';

/** Earlier versions of an idea, in its drawer: apps/web/src/components/workspace/EarlierVersions.tsx. */

const MINE = 'Packing: boots, a paper map and two days of food.';
const AGENTS = 'Packing: a GPS unit and nothing else.';

const drawer = (page: Page) => page.locator('.w-drawer');
const body = (page: Page) => drawer(page).getByRole('textbox', { name: 'Note' });
const versionsButton = (page: Page) => drawer(page).getByRole('button', { name: /^Earlier versions/ });
const panel = (page: Page) => drawer(page).locator('.w-versions');
const noteId = async (page: Page, title: string) => (await page.locator('[data-note-id]', { hasText: title }).first().getAttribute('data-note-id'))!;

/** The person, with an agent of theirs connected over OAuth; back on their board after. */
async function personWithAgent(page: Page, agent: APIRequestContext, user: string) {
  await signIn(page, user);
  const { tokens } = await connectAgent(page, agent, 'Claude E2E');
  await page.goto('/en/app');
  await expect(page.locator('.w-board')).toBeVisible();
  return tokens.access_token;
}

/** Writes the idea's text in its drawer and waits until the server has it. */
async function write(page: Page, text: string) {
  await body(page).click();
  await body(page).fill(text);
  await body(page).blur();
  await settled(page);
}

/** The drawer's own ask for the list, answered. */
const listAnswered = (page: Page) => page.waitForResponse((r) => /\/api\/notes\/[0-9a-f-]{36}\/revisions$/.test(new URL(r.url()).pathname) && r.ok());

test('@mobile an agent rewrites an idea: the person reads what was there, restores it, and the agent’s text is kept in turn', async ({ page, playwright }, info) => {
  const agent = await playwright.request.newContext({ baseURL: BASE });
  const user = freshUser('versions');
  const bearer = await personWithAgent(page, agent, user);

  // An idea never edited has no earlier version, and no control for them.
  await capture(page, 'Hiking trip');
  await settled(page);
  const answered = listAnswered(page);
  await card(page, 'Hiking trip').click();
  await answered;
  await expect(versionsButton(page)).toHaveCount(0);

  // The person writes its text: their own edits, within minutes, keep no version either.
  await write(page, MINE);
  const id = await noteId(page, 'Hiking trip');

  // An agent changes a passage over MCP; the open drawer shows it as it arrives.
  await tool(agent, bearer, 'edit_note_text', { note_id: id, old_text: 'boots, a paper map and two days of food', new_text: 'a GPS unit and nothing else' });
  await expect(body(page)).toHaveValue(AGENTS);

  // Earlier versions: the person's text from before, the agent named as who replaced it.
  await versionsButton(page).click();
  await expect(panel(page).getByRole('heading', { name: 'Earlier versions' })).toBeVisible();
  const mine = panel(page).locator('.w-versions__item', { hasText: MINE });
  await expect(mine).toBeVisible();
  await expect(mine).toContainText(`Text by ${user}`);
  await expect(mine).toContainText('replaced by Claude E2E');
  // Uva marks the agent's name, never the person's.
  await expect(mine.locator('[data-agent-name]')).toHaveText('Claude E2E');
  await expect(mine.locator('.w-versions__who:not([data-agent-name])')).toHaveText(user);
  await expect(panel(page).locator('.w-versions__item')).toHaveCount(1);

  // Read it; Esc steps back to the list before it closes anything.
  await mine.click();
  await expect(panel(page).locator('.w-versions__read')).toContainText(MINE);
  await expect(panel(page).getByRole('heading', { name: 'Hiking trip' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(mine).toBeVisible();
  await expect(mine).toBeFocused();
  await mine.click();

  // Restore: the text goes back through the editor, as if the person had typed it over.
  await panel(page).getByRole('button', { name: 'Restore this version' }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(body(page)).toHaveValue(MINE);
  await expect(body(page)).toBeFocused();
  await settled(page);
  expect(((await tool(agent, bearer, 'fetch', { id })) as { text: string }).text).toContain(MINE);

  // ⌘Z in the editor undoes the restore, and redo brings it back, each saved like any edit.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(body(page)).toHaveValue(AGENTS);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(body(page)).toHaveValue(MINE);
  await body(page).blur();
  await settled(page);
  expect(((await tool(agent, bearer, 'fetch', { id })) as { text: string }).text).toContain(MINE);

  // Nothing was lost by restoring: the agent's text is now an earlier version itself.
  await versionsButton(page).click();
  const theirs = panel(page).locator('.w-versions__item', { hasText: AGENTS });
  await expect(theirs).toBeVisible();
  await expect(theirs).toContainText('Text by Claude E2E');
  await expect(theirs).toContainText(`replaced by ${user}`);
  await expect(panel(page).locator('.w-versions__item', { hasText: MINE })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`versions-list-${info.project.name}.png`) });

  // Esc closes the list first, then the drawer.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(body(page)).toBeVisible();
  await expect(versionsButton(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
});

test('a shared link, to view or to edit, shows no earlier versions and has no route to them', async ({ page, browser, playwright }) => {
  const agent = await playwright.request.newContext({ baseURL: BASE });
  const bearer = await personWithAgent(page, agent, freshUser('versions-sharer'));
  await newBoard(page, 'Garden');
  await page.getByRole('button', { name: 'New thought' }).click();
  await page.getByRole('textbox', { name: 'Thought name' }).fill('Beds');
  await page.getByRole('textbox', { name: 'Thought name' }).press('Enter');
  await lane(page, 'Beds').getByRole('button', { name: 'New note' }).click();
  await lane(page, 'Beds').getByRole('textbox', { name: 'New note' }).fill('Tomatoes');
  await lane(page, 'Beds').getByRole('textbox', { name: 'New note' }).press('Enter');
  await lane(page, 'Beds').getByRole('textbox', { name: 'New note' }).press('Escape');
  await settled(page);
  const id = await noteId(page, 'Tomatoes');
  await tool(agent, bearer, 'update_note', { note_id: id, title: 'Tomatoes, staked' });

  // The owner has a version to read.
  await card(page, 'Tomatoes, staked').click();
  await expect(drawer(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Tomatoes, staked');
  await expect(versionsButton(page)).toBeVisible();
  await page.keyboard.press('Escape');

  const links: string[] = [];
  for (const access of ['Can view', 'Can edit'] as const) {
    await page.getByRole('button', { name: 'Board “Garden”: more actions' }).click();
    await page.getByRole('button', { name: 'Share…' }).click();
    const share = page.locator('.w-share:popover-open');
    await share.getByRole('button', { name: access }).click();
    await share.getByRole('button', { name: access === 'Can view' ? 'Create a link to view' : 'Create a link to edit' }).click();
    links.push(await share.getByRole('textbox', { name: 'Link' }).inputValue());
    await page.keyboard.press('Escape');
  }

  // Someone without an account, on the view link.
  const guest = await browser.newContext({ locale: 'en-US' });
  const visitor = await guest.newPage();
  // A signed-in person of another workspace, on the edit link.
  const other = await browser.newContext({ locale: 'en-US' });
  const editor = await other.newPage();
  await signIn(editor, freshUser('versions-editor'));

  for (const [who, url] of [[visitor, links[0]!], [editor, links[1]!]] as const) {
    let asked = false;
    who.on('request', (r) => {
      if (/\/revisions(\/|$)/.test(new URL(r.url()).pathname)) asked = true;
    });
    await who.goto(url);
    await who.getByRole('button', { name: 'Columns' }).click();
    await who.locator('.w-card', { hasText: 'Tomatoes, staked' }).click();
    await expect(drawer(who).getByRole('textbox', { name: 'Title' })).toHaveValue('Tomatoes, staked');
    await expect(versionsButton(who)).toHaveCount(0);
    expect(asked).toBe(false);

    // No route under the link, and the person's own route answers for their own workspace only.
    const token = new URL(url).pathname.split('/').at(-1)!;
    for (const path of [`/api/shared/${token}/notes/${id}/revisions`, `/api/shared/${token}/notes/${id}/revisions/1`, `/api/shared/${token}/revisions`]) {
      expect((await who.request.get(path)).status(), path).toBe(404);
    }
    const own = await who.request.get(`/api/notes/${id}/revisions`);
    expect(own.status()).toBe(who === visitor ? 401 : 404);
    expect((await who.request.get(`/api/notes/${id}/revisions/1`)).status()).toBe(who === visitor ? 401 : 404);
  }
  await guest.close();
  await other.close();
});
