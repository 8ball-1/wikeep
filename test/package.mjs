// Packs Quillhouse the way npm does, installs it in an empty folder, and runs it. Works on Windows, Mac and Linux.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'qh-pack-'));
const sh = (cmd, cwd = dir) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
sh(`npm pack --silent --pack-destination "${dir}"`, process.cwd());
writeFileSync(join(dir, 'package.json'), '{"private":true}');
sh(`npm install --no-audit --no-fund ./quillhouse-${version}.tgz`);
assert.equal(sh('npx --no-install quillhouse --version').trim(), version, 'the command runs');

const data = join(dir, 'my wiki — データ'); // spaces and other alphabets must work in paths
let out = '';
const start = async () => {
  out = '';
  const p = spawn(process.execPath, [resolve(dir, 'node_modules/quillhouse/dist/quillhouse.js'), '--port', '4811', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'] });
  p.stdout.on('data', (d) => { out += d; });
  for (let i = 0; !/Ctrl\+C/.test(out); i++) { assert.ok(i < 200, 'started'); await new Promise((r) => setTimeout(r, 50)); }
  return p;
};
const stop = (p) => new Promise((r) => { p.once('exit', r); p.kill(); });
const base = 'http://localhost:4811';
const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });

let server = await start();
const page = await (await fetch(base)).text();
for (const [, src] of page.matchAll(/(?:src|href)="(\/app\/[^"]+)"/g)) assert.equal((await fetch(base + src)).status, 200, src);
const setup = await post('/api/setup', { code: /code=(\S+)/.exec(out)[1], team: 'T', name: 'Olga', email: 'o@example.com', password: 'correct horse battery' });
assert.equal(setup.status, 200);
const cookie = setup.headers.get('set-cookie').split(';')[0];
const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
const made = await (await post('/api/pages', { space: me.spaces[0].id, title: 'Kept: "a/b\\c"?', body: 'still here' }, cookie)).json();
await stop(server);
server = await start();
assert.ok(!/setup/.test(out));
assert.equal((await (await fetch(`${base}/api/pages/${made.id}`, { headers: { cookie } })).json()).body, 'still here', 'pages survive a restart');
const cli = resolve(dir, 'node_modules/quillhouse/dist/quillhouse.js');
sh(`node "${cli}" backup "${join(dir, 'copy')}" --data "${data}"`);
assert.match(sh(`node "${cli}" export "${join(dir, 'files')}" --data "${data}"`), /Wrote 7 pages/);
await stop(server);
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`Packed, installed and ran Quillhouse ${version} on ${process.platform}.`);
