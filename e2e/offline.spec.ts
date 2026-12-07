import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { capture, card, freshUser, secondTab, settled, signIn } from './helpers';

const WORDS = ['first', 'second', 'third', 'fourth'];

test('text typed offline outlives the tab and reaches the server on reconnect', async ({ page, context }) => {
  await signIn(page, freshUser('olga'));
  const id = await card(page, 'Quick capture').getAttribute('data-note-id');
  await card(page, 'Quick capture').click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Write' }).click();
  const body = drawer.getByRole('textbox', { name: 'Note' });
  await expect(body).toBeEditable();
  const before = await body.inputValue();

  await context.setOffline(true);
  await body.focus();
  await page.keyboard.press('ControlOrMeta+End');
  for (const word of WORDS) {
    await page.keyboard.type(` ${word}`);
    // Longer than the pause after which the editor saves.
    await page.waitForTimeout(1200);
  }
  await expect(page.locator('.w-status')).toHaveAttribute('data-tone', 'off');
  await expect(page.locator('.w-status')).toHaveAttribute('title', 'Offline. Changes are saved on this device and sent when you reconnect.');

  // There is no service worker: a page cannot load offline. Closing the tab is what
  // a reload, a discarded tab or a crash leaves behind: what this browser stored.
  await page.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto('/en/app');
  await settled(again);

  const typed = `${before} ${WORDS.join(' ')}`;
  const res = await again.request.get(`/api/notes/${id}`);
  expect(res.ok()).toBe(true);
  expect(((await res.json()) as { note: { body: string } }).note.body).toBe(typed);
  await card(again, 'Quick capture').click();
  await again.getByRole('dialog').getByRole('button', { name: 'Write' }).click();
  await expect(again.getByRole('dialog').getByRole('textbox', { name: 'Note' })).toHaveValue(typed);
});

/** How many changes this browser keeps unsent, the queues of every tab together. */
function storedOps(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('noergo');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = db.transaction('cache', 'readonly').objectStore('cache').getAll(IDBKeyRange.bound('queue:', 'queue:\uffff'));
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            resolve((all.result as unknown[][]).reduce((n, queue) => n + queue.length, 0));
          };
        };
      }),
  );
}

async function titlesOnServer(page: Page): Promise<string[]> {
  const res = await page.request.get('/api/snapshot');
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { notes: Array<{ title: string }> }).notes.map((n) => n.title);
}

test('two tabs offline each keep their change, and a new tab sends both once they are closed', async ({ page, context }) => {
  await signIn(page, freshUser('tomas'));
  const other = await secondTab(context, '/en/app');
  await settled(page);
  await settled(other);

  await context.setOffline(true);
  await capture(page, 'Written in the first tab');
  await capture(other, 'Written in the second tab');
  await expect(card(page, 'Written in the first tab')).toBeVisible();
  await expect(card(other, 'Written in the second tab')).toBeVisible();
  // One tab never writes over the other's queue.
  await expect.poll(() => storedOps(page)).toBe(2);

  await page.close();
  await other.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto('/en/app');
  await settled(again);
  expect(await titlesOnServer(again)).toEqual(expect.arrayContaining(['Written in the first tab', 'Written in the second tab']));
  await expect.poll(() => storedOps(again)).toBe(0);
});

test('an edit made offline that cannot apply over a rewrite made elsewhere is kept in a new note', async ({ page, context }) => {
  await signIn(page, freshUser('rui'));
  const origin = new URL(page.url()).origin;
  const id = await card(page, 'Quick capture').getAttribute('data-note-id');
  await card(page, 'Quick capture').click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: 'Write' }).click();
  const body = drawer.getByRole('textbox', { name: 'Note' });
  await expect(body).toBeEditable();
  await settled(page);

  await context.setOffline(true);
  const typed = (await body.inputValue()).replace('everything', 'every idea');
  expect(typed).toContain('every idea');
  await body.fill(typed);
  // Longer than the pause after which the editor saves.
  await page.waitForTimeout(1200);
  await expect.poll(() => storedOps(page)).toBe(1);
  await page.close();

  // Meanwhile another device rewrites the whole text.
  await context.setOffline(false);
  const { note } = (await (await context.request.get(`/api/notes/${id}`)).json()) as { note: { version: number } };
  const rewrite = await context.request.post('/api/ops', {
    headers: { Origin: origin },
    data: { ops: [{ opId: randomUUID(), op: { type: 'note.update', id, baseVersion: note.version, body: '在另一台设备上整段重写。' } }] },
  });
  expect(((await rewrite.json()) as { results: Array<{ status: string }> }).results[0]!.status).toBe('applied');

  const again = await context.newPage();
  await again.goto('/en/app');
  await expect(again.getByText('An edit to “Quick capture” made offline could not be merged with what changed since. Your text was kept in a new note, “Quick capture (offline copy)”.')).toBeVisible();
  await settled(again);
  await expect(card(again, 'Quick capture (offline copy)')).toBeVisible();
  const notes = ((await (await again.request.get('/api/snapshot')).json()) as { notes: Array<{ id: string; title: string }> }).notes;
  const copy = notes.find((n) => n.title === 'Quick capture (offline copy)')!;
  const bodyOf = async (noteId: string) => ((await (await again.request.get(`/api/notes/${noteId}`)).json()) as { note: { body: string } }).note.body;
  expect(await bodyOf(copy.id)).toBe(typed);
  expect(await bodyOf(id!)).toBe('在另一台设备上整段重写。');
});

/** The keys this browser keeps for the app's cache, whoever they belong to. */
function cachedKeys(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('noergo');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('cache')) {
            db.close();
            return resolve([]);
          }
          const all = db.transaction('cache', 'readonly').objectStore('cache').getAllKeys();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            resolve(all.result.map(String));
          };
        };
      }),
  );
}

test('signing out in one tab sends the other to sign in, and nothing of the workspace stays in the browser', async ({ page, context }) => {
  await signIn(page, freshUser('lena'));
  const other = await secondTab(context, '/en/app');
  await settled(page);
  await settled(other);
  await expect.poll(() => cachedKeys(other)).toEqual(expect.arrayContaining([expect.stringMatching(/^snap:/)]));

  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await other.waitForURL(/\/en\/signin/);
  await page.waitForURL((url) => !url.pathname.includes('/app'));
  // Longer than the delay before a tab writes its snapshot: none is left to write it back.
  await other.waitForTimeout(2000);
  expect(await cachedKeys(other)).toEqual([]);
});

test('signing out with a change not sent yet asks first, and staying keeps it until it is sent', async ({ page, context }) => {
  await signIn(page, freshUser('ines'));
  await settled(page);
  await context.setOffline(true);
  await capture(page, 'Captured before signing out');
  await expect(card(page, 'Captured before signing out')).toBeVisible();
  await expect.poll(() => storedOps(page)).toBe(1);

  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  const warning = page.getByRole('alertdialog', { name: 'Sign out' });
  await expect(warning).toHaveText(/You have 1 change that was not sent yet\. Signing out discards it\./);
  // The choice that keeps everything is the one in focus.
  await expect(warning.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
  await expect(warning.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();
  await warning.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(warning).toBeHidden();
  await expect(page).toHaveURL(/\/en\/app/);
  expect(await storedOps(page)).toBe(1);

  await context.setOffline(false);
  await settled(page);
  await expect.poll(() => storedOps(page)).toBe(0);
  expect(await titlesOnServer(page)).toContain('Captured before signing out');
});

test('signing out with nothing unsent goes at once', async ({ page }) => {
  await signIn(page, freshUser('otto'));
  await settled(page);
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL((url) => !url.pathname.includes('/app'));
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});
