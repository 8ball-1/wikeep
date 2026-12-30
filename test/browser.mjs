// Runs the finished build in a real browser, as two people. Needs Chromium: set CHROMIUM=/path or install Google Chrome.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const data = mkdtempSync(join(tmpdir(), 'qh-browser-'));
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
let out = '';
const run = () => { out = ''; const p = spawn(process.execPath, ['dist/quillhouse.js', '--port', '4699', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] }); p.stdout.on('data', (d) => { out += d; }); return p; };
const wait = async (ok, what, ms = 10_000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };
let server = run();
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: 'chrome' });
const problems = [];
const person = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1380, height: 860 }, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`error: ${e.stack ?? e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/401|404|409|ERR_CONNECTION|ERR_NETWORK|WebSocket|ERR_EMPTY|ERR_INCOMPLETE_CHUNKED/.test(m.text())) problems.push(`console: ${m.text()}`); });
  return page;
};
const shot = async (page, name) => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const steps = [];
const step = async (name, fn) => { const t = Date.now(); await fn(); steps.push(name); console.log(`  ok  ${name} (${Date.now() - t} ms)`); };

try {
  await wait(() => /setup\?code=/.test(out), 'server start');
  const link = /http:\S+setup\?code=\S+/.exec(out)[0];
  const olga = await person();
  const base = 'http://localhost:4699';
  let shared;

  await step('sets up a new wiki', async () => {
    await olga.goto(link);
    await shot(olga, 'setup');
    await olga.getByLabel('Team name').fill('Northwind');
    await olga.getByLabel('Your name').fill('Olga Moreau');
    await olga.getByLabel('Email').fill('olga@example.com');
    await olga.getByLabel('Password').fill('correct horse battery');
    await olga.getByRole('button', { name: 'Create the wiki' }).click();
    await olga.getByRole('heading', { name: /Everything Northwind/ }).waitFor();
    await olga.getByRole('link', { name: 'Writing a page' }).first().waitFor();
  });
  await step('shows a page with code, a table and a diagram', async () => {
    await olga.locator('.side').getByRole('link', { name: 'Writing a page' }).click();
    await olga.locator('.mermaid-box svg').waitFor();
    await olga.locator('.hljs-keyword').first().waitFor();
    assert.equal(await olga.locator('.prose table tbody tr').count(), 4);
    await shot(olga, 'page');
  });
  await step('writes a page, and it saves by itself', async () => {
    await olga.getByRole('button', { name: 'Add a page to Team' }).click({ force: true });
    await olga.getByLabel('Page title').fill('Release checklist');
    await olga.getByLabel('Page title').press('Enter');
    await olga.locator('.cm-content').waitFor();
    await olga.locator('.cm-content').click();
    await olga.keyboard.type('Read this **before** every release.\n\n');
    await olga.keyboard.type('/task');
    await olga.locator('.cm-tooltip-autocomplete').waitFor();
    await olga.waitForTimeout(150);
    await olga.keyboard.press('Enter');
    await olga.keyboard.type('Tests pass\nChangelog written');
    await olga.keyboard.press('Enter');
    await olga.keyboard.press('Enter');
    await olga.keyboard.type('See [[Writ');
    await olga.locator('.cm-tooltip-autocomplete li', { hasText: 'Writing a page' }).waitFor();
    await olga.waitForTimeout(150);
    await olga.keyboard.press('Enter');
    await olga.locator('.status.saved').waitFor();
    assert.equal(await olga.locator('.cm-tick').count(), 2);
    const typed = await olga.evaluate(() => fetch(`/api/pages/${location.pathname.split('/')[2]}`).then((r) => r.json()));
    assert.match(typed.body, /^Read this \*\*before\*\* every release\.\n\n- \[ \] Tests pass\n- \[ \] Changelog written\n\nSee \[Writing a page\]\(\/p\/\w+\)/);
    await shot(olga, 'editor');
  });
  const url = new URL(olga.url()).pathname;
  const mia = await person();
  await step('invites a second person', async () => {
    await olga.goto(`${base}/settings/people`);
    await olga.getByRole('button', { name: 'Create invite link' }).click();
    const invite = await olga.getByLabel('Text to copy').inputValue();
    await mia.goto(invite);
    await mia.getByLabel('Your name').fill('Mia Tanaka');
    await mia.getByLabel('Email').fill('mia@example.com');
    await mia.getByLabel('Password').fill('correct horse battery');
    await mia.getByRole('button', { name: 'Join' }).click();
    await mia.getByRole('heading', { name: /Everything Northwind/ }).waitFor();
    await shot(mia, 'home');
  });
  await step('lets two people write on one page and see each other', async () => {
    await olga.goto(`${base}${url}?edit`);
    await mia.goto(`${base}${url}?edit`);
    await Promise.all([olga.locator('.cm-content').waitFor(), mia.locator('.cm-content').waitFor()]);
    await mia.locator('.cm-content').click();
    await mia.keyboard.press('Control+End');
    await mia.keyboard.type('\nMia was here');
    await olga.locator('.cm-line', { hasText: 'Mia was here' }).waitFor();
    await olga.locator('.cm-ySelectionInfo', { hasText: 'Mia Tanaka' }).waitFor({ state: 'attached' });
    await olga.locator('.cm-line', { hasText: 'Read this' }).click();
    await olga.keyboard.press('End');
    await olga.keyboard.type(' Always.');
    await mia.locator('.cm-line', { hasText: 'Always.' }).waitFor();
    await olga.locator('.avatars .avatar').first().waitFor();
    await shot(olga, 'together');
  });
  await step('keeps typed words when the server is killed, and sends them when it is back', async () => {
    const gone = new Promise((r) => server.once('exit', r));
    server.kill('SIGKILL');
    await gone;
    await olga.locator('.status.offline').waitFor();
    await olga.keyboard.type(' Typed while offline.');
    server = run();
    await wait(() => /is running/.test(out), 'server restart');
    await olga.locator('.status.saved').waitFor({ timeout: 15_000 });
    await mia.locator('.cm-line', { hasText: 'Typed while offline.' }).waitFor({ timeout: 15_000 });
    assert.ok(!/setup\?code/.test(out), 'the wiki survived');
    const body = await olga.evaluate((id) => fetch(`/api/pages/${id}`).then((r) => r.json()).then((p) => p.body), url.split('/')[2]);
    assert.ok(body.includes('Always. Typed while offline.') && body.includes('Mia was here'), body);
    assert.equal(body.split('Always.').length, 2, 'nothing is doubled');
  });
  await step('stamps a page as correct', async () => {
    await olga.getByRole('button', { name: 'Done' }).click();
    await olga.getByRole('button', { name: 'Set up checks' }).click();
    await olga.getByLabel('Who looks after it').selectOption({ label: 'Mia Tanaka' });
    await olga.getByLabel('How often to check it').selectOption({ label: 'Every 3 months' });
    await olga.getByRole('button', { name: 'Save' }).click();
    await olga.getByText('Mia Tanaka looks after this').waitFor();
    await olga.getByRole('button', { name: 'Still correct' }).click();
    await olga.locator('.stamp').waitFor();
    await shot(olga, 'stamped');
  });
  await step('comments on selected words', async () => {
    await mia.getByRole('button', { name: 'Done' }).click();
    await mia.locator('.prose p').first().dblclick();
    await mia.locator('.bubble.one').click();
    await mia.getByRole('textbox', { name: 'Comment' }).fill('Is this right, @Olga Moreau?');
    await mia.getByRole('button', { name: 'Comment', exact: true }).click();
    await mia.locator('.thread').waitFor();
    await olga.locator('.side-link .badge').waitFor();
    await shot(mia, 'comments');
  });
  await step('reviews an edit suggested by AI', async () => {
    const id = url.split('/')[2];
    await olga.evaluate(async (page) => {
      const post = (p, body, h = {}) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) }).then((r) => r.json());
      const { key } = await post('/api/keys', { name: 'Test', scope: 'suggest' });
      window.answer = await fetch('/mcp', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_page', arguments: { page_id: page, edits: [{ find: 'Tests pass', replace: 'All tests pass on the release branch' }], note: 'Say which branch' } } }) }).then((r) => r.json());
    }, id);
    await olga.getByRole('button', { name: '1 suggested edit' }).click();
    await olga.locator('.suggestion ins').first().waitFor();
    await shot(olga, 'suggestion');
    await olga.getByRole('button', { name: 'Accept' }).click();
    await olga.locator('.prose', { hasText: 'All tests pass on the release branch' }).waitFor();
  });
  await step('ticks a task without opening the editor', async () => {
    await olga.locator('.prose li.task input').first().check();
    await wait(() => olga.evaluate((id) => fetch(`/api/pages/${id}`).then((r) => r.json()).then((p) => p.body.includes('- [x] All tests pass')), url.split('/')[2]), 'tick stored');
    await olga.locator('.prose li.task input').first().uncheck();
    await wait(() => olga.evaluate((id) => fetch(`/api/pages/${id}`).then((r) => r.json()).then((p) => p.body.includes('- [ ] All tests pass')), url.split('/')[2]), 'untick stored');
  });
  await step('shows history and goes back', async () => {
    await olga.getByRole('button', { name: 'History' }).click();
    await olga.locator('.panel .row', { hasText: 'Accepted a suggestion' }).click();
    await olga.locator('.diff').waitFor();
    await shot(olga, 'history');
    await olga.getByRole('button', { name: 'Close' }).last().click();
    await olga.locator('.panel .row').last().click();
    await olga.locator('.diff').waitFor();
    await olga.getByRole('button', { name: 'Go back to this version' }).click();
    await olga.locator('.paper .prose', { hasText: 'All tests pass on the release branch' }).waitFor({ state: 'detached' });
  });
  await step('searches as you type', async () => {
    await olga.keyboard.press('Control+k');
    await olga.getByRole('combobox', { name: 'Search pages' }).fill('changelog');
    await olga.locator('.palette mark').first().waitFor();
    await shot(olga, 'search');
    await olga.keyboard.press('Enter');
    await olga.getByRole('heading', { name: 'Release checklist' }).waitFor();
  });
  await step('uploads a picture by pasting', async () => {
    await olga.getByRole('button', { name: 'Edit', exact: true }).click();
    await olga.locator('.cm-content').waitFor();
    await olga.locator('.cm-content').click();
    await olga.keyboard.press('Control+End');
    await olga.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 90; const g = c.getContext('2d'); g.fillStyle = '#f0b429'; g.fillRect(0, 0, 300, 90);
      const blob = await new Promise((r) => c.toBlob(r));
      const d = new DataTransfer(); d.items.add(new File([blob], 'image.png', { type: 'image/png' }));
      document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    });
    await olga.locator('.cm-content').getByText('picture-').or(olga.locator('.cm-img')).first().waitFor();
    await olga.locator('.status.saved').waitFor();
    await olga.getByRole('button', { name: 'Done' }).click();
    await wait(() => olga.evaluate(() => (document.querySelector('.prose img')?.naturalWidth ?? 0) === 300), 'picture shows');
  });
  await step('never runs code that someone puts in a page', async () => {
    await olga.evaluate(async (id) => fetch(`/api/pages/${id}/body`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: '<img src=x onerror="window.bad=1"><script>window.bad=2</script><svg onload="window.bad=3"></svg>\n\n[click](javascript:window.bad=4) <a href="javascript:window.bad=5">x</a>\n\n```mermaid\nflowchart LR\n  A["<img src=x onerror=window.bad=6>"] --> B\n  click B "javascript:window.bad=7"\n```\n\n$\\href{javascript:window.bad=8}{x}$\n\n<iframe src="javascript:parent.bad=9"></iframe><form action="https://evil.example"><button>Go</button></form>' }) }), url.split('/')[2]);
    await olga.locator('.mermaid-box svg').waitFor();
    for (const a of await olga.locator('.prose a').all()) await a.click({ timeout: 500, force: true, noWaitAfter: true }).catch(() => {});
    await olga.waitForTimeout(400);
    assert.equal(await olga.evaluate(() => window.bad), undefined);
    assert.equal(await olga.locator('.prose :is(script, iframe, form, button:not(.copy))').count(), 0);
    problems.splice(0, problems.length, ...problems.filter((p) => !/Content Security Policy|Refused to/.test(p)));
  });
  await step('shares a page with someone outside', async () => {
    await olga.goto(`${base}/`);
    await olga.locator('.side').getByRole('link', { name: 'Keeping pages true' }).click();
    await olga.getByRole('button', { name: 'Share' }).click();
    await olga.getByRole('button', { name: 'Create public link' }).click();
    shared = await olga.getByLabel('Text to copy').nth(1).inputValue();
    await shot(olga, 'share');
    const outside = await person();
    await outside.goto(shared);
    await outside.getByRole('heading', { name: 'Keeping pages true' }).waitFor();
    await shot(outside, 'public');
    await outside.goto(`${base}/`);
    await outside.getByRole('heading', { name: /Sign in to Northwind/ }).waitFor();
  });
  await step('drags a page inside another', async () => {
    await olga.goto(`${base}/`);
    const side = olga.locator('.side');
    await side.locator('.leaf', { hasText: 'Working with AI' }).dragTo(side.locator('.leaf', { hasText: 'Writing a page' }), { targetPosition: { x: 80, y: 20 } });
    await side.locator('li li .leaf', { hasText: 'Working with AI' }).waitFor();
  });
  await step('works on a phone, and in the dark', async () => {
    const state = await olga.context().storageState();
    const phone = await person({ viewport: { width: 390, height: 844 }, storageState: state, colorScheme: 'dark', hasTouch: true, isMobile: true });
    await phone.goto(`${base}/`);
    await phone.getByRole('button', { name: 'Open menu' }).click();
    await phone.locator('.side.showing').waitFor();
    await shot(phone, 'phone-menu');
    await phone.locator('.side').getByRole('link', { name: 'Writing a page' }).click();
    await phone.locator('.mermaid-box svg').waitFor();
    await shot(phone, 'phone-page');
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'nothing sticks out sideways');
    const night = await person({ storageState: state, colorScheme: 'dark' });
    await night.goto(`${base}/care`);
    await night.getByRole('heading', { name: 'Needs care' }).waitFor();
    await night.locator('.side').getByRole('link', { name: 'Writing a page' }).click();
    await night.locator('.mermaid-box svg').waitFor();
    await shot(night, 'dark');
    for (const [p, h] of [['/settings', 'Settings'], ['/settings/ai', 'Settings'], ['/settings/activity', 'Settings'], ['/notices', 'Notices']]) { await night.goto(base + p); await night.getByRole('heading', { name: h, exact: true }).waitFor(); await shot(night, `dark${p.replaceAll('/', '-')}`); }
  });
  assert.deepEqual(problems, []);
  console.log(`\nAll ${steps.length} steps passed.`);
} catch (e) {
  console.error(`\nFailed after "${steps.at(-1)}":\n${e.stack}`);
  if (problems.length) console.error(problems.join('\n'));
  if (shots) for (const [n, c] of browser.contexts().entries()) await c.pages()[0]?.screenshot({ path: join(shots, `fail-${n}.png`) }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));
  rmSync(data, { recursive: true, force: true });
}
