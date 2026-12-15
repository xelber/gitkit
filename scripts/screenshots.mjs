// Makes the README screenshots from a demo repository with sample data.
// Usage: node scripts/screenshots.mjs   (needs: npx playwright install chromium)
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, sh, write } from '../test/fixtures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs', 'screenshots');
const demo = '/tmp/gitkit-demo';
const PORT = 7499;

fs.rmSync(demo, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// ----- sample data -----
const { repo } = makeRepo(path.join(demo, 'a'), 'webshop');
const commit = (msg, files) => {
  for (const [f, c] of Object.entries(files)) write(repo, f, c);
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-qm', msg);
};
sh(repo, 'checkout', '-q', '-b', 'feature/checkout');
commit('Add checkout page', { 'src/checkout.js': 'export function checkout(cart) {\n  return cart.total;\n}\n' });
commit('Validate the cart before checkout', { 'src/checkout.js': 'export function checkout(cart) {\n  if (!cart.items.length) throw new Error("Empty cart");\n  return cart.total;\n}\n' });
sh(repo, 'checkout', '-q', 'main');
commit('Fix price rounding', { 'src/price.js': 'export const round = (n) => Math.round(n * 100) / 100;\n' });
sh(repo, 'tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0');
commit('Update docs', { 'README.md': '# Webshop\n\nA small demo shop.\n\nRun npm start.\n' });
sh(repo, 'stash', 'list');
write(repo, 'src/price.js', 'export const round = (n) => Math.round(n * 100) / 100;\nexport const tax = (n) => round(n * 0.1);\n');
sh(repo, 'stash', 'push', '-q', '-m', 'Try a new tax rule');
write(repo, 'src/app.js', 'function main() {\n  // load the catalogue\n  const items = load();\n  return items.length;\n}\n\nmodule.exports = main;\n');
write(repo, 'docs/guide.md', '# Guide\n\nHow to use the shop.\n');

const conflict = makeRepo(path.join(demo, 'b'), 'billing').repo;
sh(conflict, 'checkout', '-q', '-b', 'new-invoice');
write(conflict, 'README.md', '# Billing\n\nInvoices are sent by email.\n');
sh(conflict, 'commit', '-qam', 'Send invoices by email');
sh(conflict, 'checkout', '-q', 'main');
write(conflict, 'README.md', '# Billing\n\nInvoices are printed.\n');
sh(conflict, 'commit', '-qam', 'Print invoices');
try {
  sh(conflict, 'merge', 'new-invoice');
} catch { /* conflict expected */ }

// ----- server and browser -----
const home = path.join(demo, '.gitkit-home');
const server = spawn('node', [path.join(root, 'bin/gitkit.js'), '--port', String(PORT)], { env: { ...process.env, GITKIT_HOME: home }, stdio: 'ignore' });
const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 50; i++) {
  try {
    await fetch(base);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}
for (const p of [repo, conflict]) {
  await fetch(`${base}/api/repos`, { method: 'POST', headers: { 'X-GitKit': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }) });
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 860 } });
const shot = async (name) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log('saved', name);
};
const repoView = () => page.locator('.repo:visible');

try {
  await page.goto(base);
  await page.evaluate(() => localStorage.setItem('gk.collapsed', '{}'));
  await page.reload();
  await page.getByTestId('repo-card-webshop').waitFor();
  await shot('01-repositories');

  // File status with a selected line
  await page.getByTestId('repo-card-webshop').click();
  await repoView().locator('.unstaged-pane .file-item', { hasText: 'app.js' }).click();
  await repoView().locator('.dl.add', { hasText: 'load the catalogue' }).click();
  await repoView().getByTestId('commit-message').fill('Load the catalogue on start');
  await shot('02-file-status');

  // History with graph
  await repoView().getByTestId('nav-history').click();
  await repoView().locator('.commit-row', { hasText: 'Validate the cart' }).click();
  await shot('03-history');

  // Commit menu
  await repoView().locator('.commit-row', { hasText: 'Validate the cart' }).click({ button: 'right' });
  await shot('04-commit-menu');
  await page.keyboard.press('Escape');

  // Push dialog
  await repoView().getByTestId('tb-push').click();
  await page.locator('.modal').waitFor();
  await shot('05-push');
  await page.keyboard.press('Escape');

  // Stash view
  await repoView().locator('[data-testid^="stash-"]').first().click();
  await page.locator('.modal .file-item').first().waitFor();
  await shot('06-stash');
  await page.keyboard.press('Escape');

  // Search
  await repoView().getByTestId('nav-search').click();
  await repoView().getByTestId('search-input').fill('checkout');
  await repoView().getByTestId('search-input').press('Enter');
  await repoView().locator('.history-view:visible .commit-rows .commit-row').first().waitFor();
  await shot('07-search');

  // Conflict
  await page.getByTestId('tab-home').click();
  await page.getByTestId('repo-card-billing').click();
  await repoView().locator('.unstaged-pane .file-item', { hasText: 'README.md' }).click();
  await shot('08-conflict');
  await repoView().getByTestId('edit-merge').click();
  await page.locator('.modal').waitFor();
  await shot('09-merge-editor');
  await page.keyboard.press('Escape');

  // Dark theme
  await page.getByTestId('theme-toggle').click();
  await page.getByTestId('tab-webshop').click();
  await repoView().getByTestId('nav-history').click();
  await shot('10-dark-theme');
} finally {
  await browser.close();
  server.kill();
}
