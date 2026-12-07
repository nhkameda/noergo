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
