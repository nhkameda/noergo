import { expect, test } from '@playwright/test';
import { card, freshUser, settled, signIn } from './helpers';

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
