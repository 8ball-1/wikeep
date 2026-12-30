// How does Wikeep hold up with a big team? Runs the finished build with thousands of pages and hundreds of people.
// node build.mjs && node test/load.mjs            (PAGES, PEOPLE, TYPING and LASTS change the size)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as sync from 'y-protocols/sync';
import * as enc from 'lib0/encoding';
import * as dec from 'lib0/decoding';

process.removeAllListeners('warning');
const N = (k, d) => Number(process.env[k] ?? d);
const [PAGES, PEOPLE, TYPING, SECONDS] = [N('PAGES', 20_000), N('PEOPLE', 300), N('TYPING', 60), N('LASTS', 20)];
const PORT = N('PORT', 4900 + Math.floor(Math.random() * 90));
const dir = mkdtempSync(join(tmpdir(), 'wk-load-'));
const app = process.env.APP ?? 'dist/wikeep.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let out = '';
const start = async () => { out = ''; const p = spawn(process.execPath, [...(process.env.NODE_ARGS?.split(" ") ?? []), app, '--port', String(PORT), '--data', dir], { stdio: ['ignore', 'pipe', 'inherit'] }); p.stdout.on('data', (d) => { out += d; }); for (let i = 0; !/Ctrl\+C/.test(out); i++) { if (i > 1200) throw new Error('The server did not start'); await sleep(50); } return p; };
const stop = (p) => new Promise((r) => { p.once('exit', r); p.kill('SIGTERM'); });

const agent = new Agent({ keepAlive: true, maxSockets: 200 });
const call = (path, { method = 'GET', cookie = '', body, type = 'application/json' } = {}) => new Promise((done, fail) => {
  const began = performance.now();
  const r = request({ host: '127.0.0.1', port: PORT, path, method, agent, headers: { cookie, 'accept-encoding': 'gzip', ...(body ? { 'content-type': type, 'content-length': body.length } : {}) } }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => done({ ms: performance.now() - began, status: res.statusCode, headers: res.headers, data: Buffer.concat(parts) }));
  });
  r.on('error', fail);
  r.end(body);
});

// ---------- a big wiki ----------
let seed = 7;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(random() * a.length)];
const syllables = 'ba be bi bo bu da de di do du ka ke ki ko ku la le li lo lu ma me mi mo mu na ne ni no nu pa pe pi po pu ra re ri ro ru sa se si so su ta te ti to tu'.split(' ');
const vocabulary = Array.from({ length: 6000 }, () => Array.from({ length: 2 + Math.floor(random() * 3) }, () => pick(syllables)).join(''));
const words = (n) => Array.from({ length: n }, () => vocabulary[Math.floor(random() ** 2 * 6000)]).join(' ');
const id = (n) => `p${n.toString(36).padStart(8, '0')}`;
const people = Array.from({ length: PEOPLE }, (_, i) => ({ id: `u${i}`, token: `person-${i}-of-the-load-test`, cookie: `wikeep=person-${i}-of-the-load-test` }));
const owner = { cookie: 'wikeep=owner-of-the-load-test' };
const spaces = Array.from({ length: 10 }, (_, i) => `space${i}`);
const { DatabaseSync } = await import('node:sqlite');
let server = await start();
await stop(server);
const open = (at) => { const db = new DatabaseSync(join(at, 'wiki.db')); db.exec('PRAGMA cache_size = -400000; PRAGMA synchronous = OFF; PRAGMA foreign_keys = OFF'); return db; };
const version = (() => { const db = open(dir); const v = db.prepare('PRAGMA user_version').get().user_version; db.close(); return v; })();
// Making this many pages takes minutes, so they are kept for next time.
const kept = join(tmpdir(), `wikeep-load-${PAGES}-${PEOPLE}-v${version}`);
if (!existsSync(join(kept, 'done'))) {
  const now = Date.now();
  const db = open(dir);
  const add = (table, row) => { const k = Object.keys(row); (add[table] ??= db.prepare(`INSERT INTO ${table} (${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`)).run(...Object.values(row)); };
  const person = (u, token, role) => { add('users', { id: u, email: `${u}@example.com`, name: `Person ${u}`, password: 'none', role, color: '#336789', created_at: now }); add('sessions', { hash: createHash('sha256').update(token).digest('hex'), user_id: u, expires_at: now + 1e11 }); };
  db.exec('BEGIN');
  db.exec("INSERT INTO settings VALUES ('team', 'Big')");
  person('olga', 'owner-of-the-load-test', 'owner');
  for (const p of people) person(p.id, p.token, 'member');
  for (const [i, s] of spaces.entries()) add('spaces', { id: s, name: `Space ${i}`, position: i + 1, created_at: now });
  for (let i = 0; i < PAGES; i++) {
    const s = i % 10;
    const parent = i >= 200 && random() < 0.85 ? id(s + 10 * Math.floor(random() * Math.min(i / 10 - 1, PAGES / 100))) : null;
    const other = id(s + 10 * Math.floor(random() * (i / 10)));
    const body = `${Array.from({ length: 6 }, () => `## ${words(3)}\n\n${words(70)}`).join('\n\n')}\n\nSee [another page](/p/${other}).\n`;
    const at = now - Math.floor(random() * 3e10);
    const title = words(3);
    add('pages', { n: i + 1, id: id(i), space_id: spaces[s], parent_id: parent, position: i, title, created_by: pick(people).id, updated_by: pick(people).id, created_at: at, updated_at: at });
    add('texts', { n: i + 1, body });
    add('pages_fts', { rowid: i + 1, title: `${title}  `, body: `${body}\n\n` });
    add('revisions', { page_id: id(i), title, body, user_id: pick(people).id, via: 'web', started_at: at, saved_at: at });
    add('links', { from_id: id(i), to_id: other });
    for (const p of new Set(Array.from({ length: 10 }, () => pick(people).id))) add('visits', { user_id: p, page_id: id(i), at });
  }
  db.exec('DELETE FROM to_index; COMMIT');
  db.close();
  console.log(`Made the pages in ${Math.round((Date.now() - now) / 1000)} s`);
  cpSync(dir, kept, { recursive: true });
  writeFileSync(join(kept, 'done'), '');
} else { rmSync(dir, { recursive: true }); cpSync(kept, dir, { recursive: true }); }
console.log(`${PAGES.toLocaleString()} pages, ${PEOPLE} people, ${TYPING} typing\n`);

// ---------- everyone arrives ----------
const began = performance.now();
server = await start();
console.log(`starts in          ${Math.round(performance.now() - began)} ms`);
const stat = () => { const f = readFileSync(`/proc/${server.pid}/stat`, 'utf8').split(' '); return { cpu: (Number(f[13]) + Number(f[14])) * 10, mb: Number(f[23]) * 4096 / 1e6 }; };
const times = {};
const note = (what, ms) => (times[what] ??= []).push(ms);
let failures = 0;
const visit = async (what, path, who) => { try { const r = await call(path, { cookie: who.cookie }); if (r.status !== 200) failures++; note(what, r.ms); return r; } catch { failures++; } };

let events = 0;
const streams = people.map((p) => { const r = request({ host: '127.0.0.1', port: PORT, path: '/api/stream', headers: { cookie: p.cookie } }, (res) => res.on('data', (d) => { events += d.toString().split('data:').length - 1; })); r.on('error', () => {}); r.end(); return r; });

class Typist {
  doc = new Y.Doc();
  text = this.doc.getText('body');
  waiting = [];
  constructor(pageId, who) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}/live/${pageId}`, { headers: { cookie: who.cookie, origin: `http://127.0.0.1:${PORT}` } });
    this.ws.binaryType = 'arraybuffer';
    this.ws.on('error', () => { failures++; });
    this.doc.on('update', (u, origin) => { if (origin === this || this.ws.readyState !== 1) return; const e = enc.createEncoder(); enc.writeVarUint(e, 0); sync.writeUpdate(e, u); this.ws.send(enc.toUint8Array(e)); });
    this.ready = new Promise((done) => {
      this.ws.on('open', () => { const e = enc.createEncoder(); enc.writeVarUint(e, 0); sync.writeSyncStep1(e, this.doc); this.ws.send(enc.toUint8Array(e)); });
      this.ws.on('message', (m) => {
        const d = dec.createDecoder(new Uint8Array(m));
        const kind = dec.readVarUint(d);
        if (kind === 2) { for (const w of this.waiting.splice(0)) note('typed to stored', performance.now() - w); return; }
        if (kind !== 0) return;
        const e = enc.createEncoder(); enc.writeVarUint(e, 0);
        const step = sync.readSyncMessage(d, e, this.doc, this);
        if (enc.length(e) > 1) this.ws.send(enc.toUint8Array(e));
        if (step === 1) done();
        if (step === 2 && this.friend?.sent) { note('typed to seen by others', performance.now() - this.friend.sent); this.friend.sent = 0; }
      });
    });
  }
  type() { if (this.ws.readyState !== 1) return; this.waiting.push(performance.now()); this.sent = performance.now(); this.text.insert(Math.floor(this.text.length / 2), pick('abcdefghij'.split(''))); }
}
const typists = [];
for (let i = 0; i < TYPING; i += 2) { const p = id(Math.floor(Math.random() * PAGES)); const [a, b] = [new Typist(p, people[i % PEOPLE]), new Typist(p, people[(i + 1) % PEOPLE])]; b.friend = a; typists.push(a, b); }
await Promise.all(typists.map((x) => x.ready));

let live = true;
const every = (ms, fn) => { void (async () => { while (live) { const t = performance.now(); void fn(); await sleep(Math.max(1, ms - (performance.now() - t))); } })(); };
every(25, () => visit('health check', '/healthz', people[0]));
every(200, () => { for (const x of typists) if (Math.random() < 0.8) x.type(); });
every(33, () => visit('open a page', `/api/pages/${id(Math.floor(Math.random() * PAGES))}`, pick(people)));
every(100, () => visit('search', `/api/search?q=${encodeURIComponent(words(1 + Math.floor(Math.random() * 2)))}`, pick(people)));
every(500, () => visit('search, two letters', `/api/search?q=${pick(syllables)}`, pick(people)));
every(250, () => visit('home', '/api/home', pick(people)));
every(400, () => visit('list of pages', `/api/spaces/${pick(spaces)}/tree`, pick(people)));
every(2000, () => visit('needs care', '/api/care', pick(people)));
const report = (title, cpu, seconds) => {
  console.log(`\n${title}`);
  for (const [k, v] of Object.entries(times)) { v.sort((a, b) => a - b); const q = (p) => v[Math.min(v.length - 1, Math.floor(v.length * p))].toFixed(0).padStart(6); console.log(`  ${k.padEnd(26)} ${String(v.length).padStart(6)} times   middle ${q(0.5)} ms   95% ${q(0.95)} ms   99% ${q(0.99)} ms   slowest ${q(1)} ms`); delete times[k]; }
  console.log(`  processor ${Math.round(cpu / seconds / 10)}%, memory ${Math.round(stat().mb)} MB, ${events} events sent, ${failures} failures`);
};
await sleep(2000);
for (const k of Object.keys(times)) delete times[k];
events = 0;
let cpu = stat().cpu;
await sleep(SECONDS * 1000);
report('Everyday use', stat().cpu - cpu, SECONDS);

// ---------- heavy jobs while people work ----------
const heavy = async (title, run) => { events = 0; cpu = stat().cpu; const t = performance.now(); const r = await run(); const s = (performance.now() - t) / 1000; report(`${title}: took ${s.toFixed(1)} s`, stat().cpu - cpu, s); return r; };
const zip = zipSync(Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`Notes/${i % 40}/${i}.md`, strToU8(`# ${words(3)}\n\n${words(300)}`)])), { level: 1 });
if (!process.env.LIGHT) {
  await heavy('Exporting a space of 2,000 pages', () => call(`/api/spaces/${spaces[0]}/export`, { cookie: people[0].cookie }));
  await heavy('Importing 2,000 pages', () => call(`/api/spaces/${spaces[1]}/import`, { cookie: people[0].cookie, method: 'POST', body: Buffer.from(zip), type: 'application/zip' }));
  await heavy('Making a full copy', () => call('/api/admin/copynow', { cookie: owner.cookie, method: 'PUT', body: Buffer.from('{}') }));
}
live = false;
await sleep(500);
for (const s of streams) s.destroy();
for (const x of typists) x.ws.terminate();
await stop(server);
agent.destroy();
rmSync(dir, { recursive: true, force: true });
