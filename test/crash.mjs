// What happens when things go wrong: the power goes out, the disk is full, two copies are started, an update meets old data.
// Runs the finished build, the way people do. node build.mjs && node test/crash.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as sync from 'y-protocols/sync';
import * as enc from 'lib0/encoding';
import * as dec from 'lib0/decoding';

process.removeAllListeners('warning');
const cli = resolve('dist/wikeep.js');
const top = mkdtempSync(join(tmpdir(), 'wk-crash-'));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let port = 4300 + Math.floor(Math.random() * 300);
const password = 'correct horse battery';

class Wiki {
  constructor(name, env = {}) { this.data = join(top, name); this.env = env; }
  async start(args = []) {
    this.port = ++port;
    this.out = '';
    this.p = spawn(process.execPath, [...args, cli, '--port', String(this.port), '--data', this.data], { env: { ...process.env, ...this.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [this.p.stdout, this.p.stderr]) s.on('data', (d) => { this.out += d; });
    this.ended = new Promise((r) => this.p.once('exit', (code, signal) => r({ code, signal })));
    let over = false;
    void this.ended.then(() => { over = true; });
    for (let i = 0; !/Ctrl\+C/.test(this.out); i++) { if (over || i > 600) throw new Error(`It did not start:\n${this.out}`); await pause(50); }
    this.base = `http://localhost:${this.port}`;
    return this;
  }
  async call(path, method = 'GET', body, headers = {}) {
    const r = await fetch(`${this.base}/api${path}`, { method, headers: { cookie: this.cookie ?? '', ...(body !== undefined && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) });
    if (r.headers.get('set-cookie')) this.cookie = r.headers.get('set-cookie').split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  async setup() {
    const code = /code=(\S+)/.exec(this.out)[1];
    assert.equal((await this.call('/setup', 'POST', { code, team: 'Crash', name: 'Olga', email: 'o@example.com', password })).status, 200);
    this.space = (await this.call('/me')).data.spaces[0].id;
    return this;
  }
  page(body = '', title = 'Page') { return this.call('/pages', 'POST', { space: this.space, title, body }).then((r) => r.data.id); }
  text(id) { return this.call(`/pages/${id}`).then((r) => r.data.body); }
  async stop() { this.p.kill('SIGTERM'); return this.ended; }
  async kill() { this.p.kill('SIGKILL'); return this.ended; }
}

/** An editor in a browser tab. `safe` is how much of its own typing the server says is stored. */
class Tab {
  doc = new Y.Doc();
  text = this.doc.getText('body');
  safe = '';
  sent = new Map();
  constructor(wiki, page) {
    this.page = page;
    this.doc.on('update', (u, from) => { if (from === this) return; this.sent.set(this.clock(), this.text.toString()); if (this.ws.readyState === 1) this.send(0, (e) => sync.writeUpdate(e, u)); });
    this.open(wiki);
  }
  clock() { return Y.decodeStateVector(Y.encodeStateVector(this.doc)).get(this.doc.clientID) ?? 0; }
  send(kind, write) { const e = enc.createEncoder(); enc.writeVarUint(e, kind); write(e); this.ws.send(enc.toUint8Array(e)); }
  open(wiki) {
    this.ws = new WebSocket(`ws://localhost:${wiki.port}/live/${this.page}`, { headers: { cookie: wiki.cookie, origin: wiki.base } });
    this.ws.binaryType = 'arraybuffer';
    this.ws.on('error', () => {});
    this.gone = new Promise((r) => this.ws.on('close', r));
    this.ready = new Promise((done) => {
      this.ws.on('open', () => this.send(0, (e) => sync.writeSyncStep1(e, this.doc)));
      this.ws.on('message', (m) => {
        const d = dec.createDecoder(new Uint8Array(m));
        const kind = dec.readVarUint(d);
        if (kind === 3) this.trouble = true;
        if (kind === 2) { this.trouble = false; const at = Y.decodeStateVector(dec.readVarUint8Array(d)).get(this.doc.clientID) ?? 0; if (this.sent.has(at)) this.safe = this.sent.get(at); }
        if (kind !== 0) return;
        const e = enc.createEncoder(); enc.writeVarUint(e, 0);
        const step = sync.readSyncMessage(d, e, this.doc, this);
        if (enc.length(e) > 1) this.ws.send(enc.toUint8Array(e));
        if (step === 1) done();
      });
    });
  }
  type(s) { this.text.insert(this.text.length, s); }
}
const until = async (ok, what, ms = 15_000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) throw new Error(`Timed out: ${what}`); await pause(30); } };
const run = (args, opts = {}) => { const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', ...opts }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };

let failed = 0;
const only = process.argv[2];
const check = async (what, run2) => {
  if (only && !what.includes(only)) return;
  const began = Date.now();
  try { await run2(); console.log(`ok   ${what} (${((Date.now() - began) / 1000).toFixed(1)} s)`); } catch (e) { failed++; console.error(`FAIL ${what}\n${e.stack}`); }
};

await check('keeps every word it said was saved, when it is killed again and again', async () => {
  const w = await (await new Wiki('killed').start()).setup();
  const pages = await Promise.all([w.page('Start.\n'), w.page(''), w.page('a'.repeat(200_000))]);
  const tabs = pages.map((p) => new Tab(w, p));
  await Promise.all(tabs.map((t) => t.ready));
  let word = 0;
  for (let round = 0; round < 6; round++) {
    let typing = true;
    const typist = (async () => { while (typing) { for (const t of tabs) t.type(` w${word}`); word++; await pause(15); } })();
    await pause(500 + Math.random() * 700);
    await w.kill();
    typing = false;
    await typist;
    const promised = tabs.map((t) => t.safe);
    await Promise.all(tabs.map((t) => t.gone));
    await w.start();
    for (const [i, p] of pages.entries()) assert.ok((await w.text(p)).startsWith(promised[i]), `page ${i} lost words after kill ${round + 1}`);
    // The tabs are still open. They come back with everything, once.
    for (const t of tabs) t.open(w);
    await Promise.all(tabs.map((t) => t.ready));
    await until(async () => (await Promise.all(pages.map((p) => w.text(p)))).every((x, i) => x === tabs[i].text.toString()), 'everything typed to arrive');
  }
  const said = (await w.text(pages[1])).trim().split(' ');
  assert.deepEqual(said, Array.from({ length: word }, (_, i) => `w${i}`), 'every word is there once, in order');
  for (const t of tabs) t.ws.close();
  await w.stop();
  const r = run(['check', '--data', w.data]);
  assert.equal(r.code, 0, r.out);
});

await check('stores what was typed a moment ago when it is asked to stop', async () => {
  if (process.platform === 'win32') return; // Windows has no way to ask nicely
  const w = await (await new Wiki('stopped').start()).setup();
  const page = await w.page('');
  const tab = new Tab(w, page);
  await tab.ready;
  tab.type('the very last words');
  await pause(60);
  assert.deepEqual(await w.stop(), { code: 0, signal: null });
  await w.start();
  assert.equal(await w.text(page), 'the very last words');
  await w.stop();
});

await check('refuses to run twice on the same data, and says why', async () => {
  const w = await (await new Wiki('twice').start()).setup();
  const second = spawn(process.execPath, [cli, '--port', String(++port), '--data', w.data], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const s of [second.stdout, second.stderr]) s.on('data', (d) => { said += d; });
  const code = new Promise((r) => second.once('exit', r));
  await pause(2500);
  assert.equal(second.exitCode, null, 'it waits a while, in case the first one is just stopping');
  assert.doesNotMatch(said, /is running/);
  // Commands still work next to a running wiki.
  assert.match(run(['backup', join(top, 'while-running'), '--data', w.data]).out, /Saved a copy of 6 pages/);
  assert.match(run(['restore', join(top, 'while-running'), '--data', w.data]).out, /The wiki is running\. Stop it first/);
  // The first one goes away, so the second takes over with no gap to speak of.
  await w.stop();
  await until(() => /is running/.test(said), 'the second to take over');
  const third = new Wiki('twice');
  await assert.rejects(third.start(), /Another Wikeep is already using/);
  second.kill();
  await code;
});

await check('goes back to a copy, and keeps what was there', async () => {
  const w = await (await new Wiki('restored').start()).setup();
  const page = await w.page('first version');
  const file = (await w.call(`/pages/${page}/files?name=note.txt`, 'POST', Buffer.from('in the file'))).data.url;
  assert.equal((await w.call('/admin/copies', 'PUT', { daily: true, keep: 3 })).status, 200);
  assert.equal((await w.call('/admin/copynow', 'PUT', {})).status, 200);
  const [copy] = (await w.call('/admin')).data.copies.have;
  assert.equal(copy.files, 1);
  const from = join(w.data, 'backups', copy.name);
  if (process.platform !== 'win32') assert.equal(statSync(join(from, 'files', file.split('/')[2])).ino, statSync(join(w.data, 'files', file.split('/')[2])).ino, 'a copy on the same disk shares the files');
  await w.call(`/pages/${page}/body`, 'PUT', { body: 'a mistake' });
  await w.call(`/pages/${page}`, 'DELETE');
  await w.call(`/pages/${page}/forever`, 'DELETE');
  await w.stop();
  const r = run(['restore', from, '--data', w.data]);
  assert.match(r.out, /The wiki is back to the copy/);
  await w.start();
  assert.equal(await w.text(page), 'first version');
  assert.equal(await (await fetch(w.base + file, { headers: { cookie: w.cookie } })).text(), 'in the file');
  await w.stop();
  const aside = readdirSync(w.data).find((f) => f.startsWith('before-restore-'));
  assert.ok(existsSync(join(w.data, aside, 'wiki.db')));
  // A damaged copy is refused before anything is touched.
  const bad = join(top, 'bad');
  cpSync(from, bad, { recursive: true });
  const db = readFileSync(join(bad, 'wiki.db'));
  db.fill(1, 8192, 60_000);
  writeFileSync(join(bad, 'wiki.db'), db);
  const no = run(['restore', bad, '--data', w.data]);
  assert.equal(no.code, 1);
  assert.match(no.out, /cannot be used/);
  assert.equal(run(['check', '--data', w.data]).code, 0);
});

await check('finds missing files, and mends the search index', async () => {
  const w = await (await new Wiki('mended').start()).setup();
  const page = await w.page('pineapple');
  const file = (await w.call(`/pages/${page}/files?name=plan.pdf`, 'POST', Buffer.from('x'))).data.url.split('/')[2];
  await w.stop();
  rmSync(join(w.data, 'files', file));
  const r = run(['check', '--data', w.data]);
  assert.equal(r.code, 1);
  assert.match(r.out, /plan\.pdf on “Page”/);
  writeFileSync(join(w.data, 'files', file), 'x');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(w.data, 'wiki.db'));
  db.exec("DELETE FROM pages_fts WHERE rowid > 0");
  db.close();
  assert.match(run(['check', '--data', w.data]).out, /Search does not know every page/);
  assert.match(run(['check', '--repair', '--data', w.data]).out, /learns them again/);
  await w.start();
  await until(async () => (await w.call('/search?q=pineapple')).data.length === 1, 'search to know the page again');
  await w.stop();
});

await check('hands the wiki to a new owner from the command line', async () => {
  const w = await (await new Wiki('owned').start()).setup();
  const { link } = (await w.call('/invites', 'POST', { role: 'member' })).data;
  const sam = new Wiki('owned');
  sam.base = w.base;
  assert.equal((await sam.call(`/invite/${link.split('/').pop()}`, 'POST', { name: 'Sam', email: 'sam@example.com', password })).status, 200);
  assert.match(run(['owner', 'sam@example.com', '--data', w.data]).out, /Sam is the owner now/);
  // The running wiki notices straight away.
  assert.equal((await sam.call('/me')).data.user.role, 'owner');
  assert.equal((await w.call('/me')).data.user.role, 'admin');
  await w.stop();
});

rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(failed ? `\n${failed} failed` : '\nAll good.');
process.exit(failed ? 1 : 0);
