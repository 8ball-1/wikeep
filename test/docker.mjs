// Runs the finished image, sets it up, restarts it, and checks nothing is lost.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
const sh = (c) => execSync(c, { encoding: 'utf8' }).trim();
const logs = () => execSync('docker logs wk-test 2>&1', { encoding: 'utf8' });
const base = 'http://localhost:4600';
const up = async () => { for (let i = 0; i < 100; i++) { if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) return; await new Promise((r) => setTimeout(r, 200)); } throw new Error(`did not start:\n${logs()}`); };
try {
  sh('docker volume create wk-data');
  sh('docker run -d --name wk-test -p 4600:4600 -v wk-data:/data wikeep');
  await up();
  assert.equal(sh('docker exec wk-test id -un'), 'node', 'does not run as root');
  const r = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: /code=(\S+)/.exec(logs())[1], team: 'T', name: 'O', email: 'o@example.com', password: 'correct horse battery' }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie').split(';')[0];
  sh('docker rm -f wk-test');
  sh('docker run -d --name wk-test -p 4600:4600 -v wk-data:/data wikeep');
  await up();
  assert.equal((await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()).team, 'T', 'the wiki survives a new container');
  for (let i = 0; sh("docker inspect -f '{{.State.Health.Status}}' wk-test") !== 'healthy'; i++) { assert.ok(i < 80, 'health check passes'); await new Promise((r2) => setTimeout(r2, 500)); }
  console.log(`Docker image works. Size: ${sh("docker image inspect wikeep -f '{{.Size}}'") / 1e6 | 0} MB`);
} finally { try { sh('docker rm -f wk-test'); sh('docker volume rm wk-data'); } catch { /* already gone */ } }
