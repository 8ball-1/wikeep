// Builds the Python package, installs it in an empty environment, and runs it without any other Node.js around.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const windows = process.platform === 'win32';
const dir = mkdtempSync(join(tmpdir(), 'wk-python-'));
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
run(process.execPath, ['python/build.mjs', dir]);
const wheel = readdirSync(dir).find((f) => f.endsWith('.whl'));
assert.equal(wheel, `wikeep-${version}-py3-none-any.whl`);
run(windows ? 'python' : 'python3', ['-m', 'venv', join(dir, 'env')]);
const bin = join(dir, 'env', windows ? 'Scripts' : 'bin');
run(join(bin, windows ? 'python.exe' : 'python'), ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', join(dir, wheel)]);

const command = join(bin, windows ? 'wikeep.exe' : 'wikeep');
const env = windows ? process.env : { HOME: dir, PATH: '/usr/bin:/bin' };
assert.equal(run(command, ['--version'], { env }).trim(), version);
let out = '';
const p = spawn(command, ['--port', '4812', '--data', join(dir, 'data')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
p.stdout.on('data', (d) => { out += d; });
for (let i = 0; !/Ctrl\+C/.test(out); i++) { assert.ok(i < 400, 'started'); await new Promise((r) => setTimeout(r, 50)); }
const page = await (await fetch('http://localhost:4812')).text();
for (const [, src] of page.matchAll(/(?:src|href)="(\/app\/[^"]+)"/g)) assert.equal((await fetch(`http://localhost:4812${src}`)).status, 200, src);
assert.equal((await (await fetch('http://localhost:4812/api/me')).json()).setup, true);
if (windows) run('taskkill', ['/pid', String(p.pid), '/t', '/f']);
else { const ended = new Promise((r) => p.once('exit', (code) => r(code))); p.kill('SIGINT'); assert.equal(await ended, 0, 'stops cleanly'); }
await new Promise((r) => setTimeout(r, 300));
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
console.log(`Built, installed and ran the Python package of Wikeep ${version} on ${process.platform}.`);
