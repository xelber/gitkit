import { test as base, expect } from '@playwright/test';
import { makeRepo, tmpDir } from '../fixtures.js';

let counter = 0;
export const uniqueName = (prefix = 'proj') => `${prefix}${Date.now().toString(36)}${counter++}`;

// Fail any test that throws an uncaught error in the page.
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});
export { expect };

/** Make a fixture repository, bookmark it and open it in the UI. */
export async function openFixture(page, request, prepare) {
  const name = uniqueName();
  const fx = makeRepo(tmpDir(), name);
  if (prepare) prepare(fx);
  const res = await request.post('/api/repos', { headers: { 'X-GitKit': '1' }, data: { path: fx.repo } });
  expect(res.ok()).toBeTruthy();
  await page.goto('/');
  await page.getByTestId(`repo-card-${name}`).click();
  await expect(page.getByTestId('current-branch')).toBeVisible();
  return { ...fx, name };
}

export const unstaged = (page) => page.getByTestId('unstaged-list');
export const staged = (page) => page.getByTestId('staged-list');
export const fileItem = (list, text) => list.locator('.file-item', { hasText: text });
export const dialog = (page) => page.locator('.modal').last();
export async function okDialog(page) {
  await page.locator('.modal').last().getByTestId('dialog-ok').click();
}
export async function sidebarItem(page, testid) {
  return page.getByTestId(testid);
}
export async function waitIdle(page) {
  await expect(page.locator('.busy')).toHaveCount(0);
}
