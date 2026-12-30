#!/usr/bin/env node
import { existsSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

declare const VERSION: string;

const HELP = `Wikeep ${VERSION}, a team wiki that runs as one small program.

  wikeep                      Start the wiki
  wikeep backup <folder>      Save a full copy. Safe while the wiki is running.
  wikeep export <folder>      Write every page as Markdown files
  wikeep password <email>     Set a new password for someone, and turn off their two-step sign-in

Options
  --port <number>    Port to listen on (default 4600)
  --host <address>   Address to listen on (default 127.0.0.1, this computer only)
  --data <folder>    Where to keep everything (default ~/.wikeep)
  --url <address>    The address people use, such as https://wiki.example.com
  --behind-proxy     Trust the visitor address that your proxy passes on

Each option can also be set in the environment: WIKEEP_PORT, WIKEEP_HOST,
WIKEEP_DATA, WIKEEP_URL, WIKEEP_BEHIND_PROXY, WIKEEP_MAX_UPLOAD_MB.`;

function args(argv: string[]) {
  const words: string[] = [];
  const o: Record<string, string> = {};
  const take = ['port', 'host', 'data', 'url'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('-')) { words.push(a); continue; }
    const [k, v] = a.replace(/^--?/, '').split(/=(.*)/s) as [string, string?];
    if (take.includes(k)) { const value = v ?? argv[++i]; if (!value) stop(`--${k} needs a value.`); o[k] = value!; }
    else if (['behind-proxy', 'help', 'h', 'version', 'v'].includes(k)) o[k] = '1';
    else stop(`There is no option called ${a}. Run "wikeep --help" to see them all.`);
  }
  return { words, o };
}
function stop(message: string): never { console.error(message); process.exit(1); }

const { words, o } = args(process.argv.slice(2));
if (o.help || o.h || words[0] === 'help') { console.log(HELP); process.exit(0); }
if (o.version || o.v) { console.log(VERSION); process.exit(0); }

const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
if (major < 22 || (major === 22 && minor < 16)) stop(`Wikeep needs Node.js 22.16 or newer. This is ${process.versions.node}. Get a newer one from https://nodejs.org`);

// Node prints a notice that its built-in SQLite is new. It is not useful to people running a wiki.
const warn = process.emitWarning.bind(process);
process.emitWarning = ((w: any, ...rest: any[]) => { if (!/SQLite is an experimental/.test(String(w?.message ?? w))) (warn as any)(w, ...rest); }) as typeof process.emitWarning;

const { Db } = await import('./db.ts');
const { createApp } = await import('./app.ts');
const { Access, goodPassword, hashPassword, log } = await import('./core.ts');
const { Files, backup, exportSpace, writeTree } = await import('./files.ts');

const env = process.env;
const data = resolve(o.data ?? env.WIKEEP_DATA ?? join(homedir(), '.wikeep'));
const command = words[0] ?? 'start';
if (command !== 'start' && !existsSync(join(data, 'wiki.db'))) stop(`There is no wiki in ${data}. Use --data to point at the right folder.`);

if (command === 'start') {
  const port = Number(o.port ?? env.WIKEEP_PORT ?? env.PORT ?? 4600);
  if (!Number.isInteger(port) || port < 0 || port > 65535) stop('The port must be a number from 0 to 65535.');
  const host = o.host ?? env.WIKEEP_HOST ?? '127.0.0.1';
  const publicUrl = o.url ?? env.WIKEEP_URL;
  if (publicUrl && !/^https?:\/\/[^/]+\/?$/.test(publicUrl)) stop('--url must look like https://wiki.example.com, with nothing after the name.');
  const upload = Number(env.WIKEEP_MAX_UPLOAD_MB ?? 50);
  if (!(upload > 0)) stop('WIKEEP_MAX_UPLOAD_MB must be a number above 0.');
  const db = new Db(data);
  const app = createApp(db, { publicDir: join(dirname(fileURLToPath(import.meta.url)), 'public'), version: VERSION, publicUrl, trustProxy: !!(o['behind-proxy'] ?? env.WIKEEP_BEHIND_PROXY), maxUploadMb: upload });
  app.server.on('error', (e: NodeJS.ErrnoException) => stop(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Try: wikeep --port ${port + 1}` : e.message));
  app.server.listen(port, host, () => {
    const at = app.server.address() as { port: number };
    const base = publicUrl?.replace(/\/+$/, '') ?? `http://${host === '0.0.0.0' || host === '::' || host === '127.0.0.1' ? 'localhost' : host}:${at.port}`;
    console.log(`\n  Wikeep ${VERSION} is running.\n`);
    if (app.needsSetup()) console.log(`  Open this link to set it up:\n  ${base}/setup?code=${app.setupCode}\n`);
    else console.log(`  Open ${base}\n`);
    console.log(`  Everything is kept in ${data}\n  Press Ctrl+C to stop.\n`);
  });
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { if (closing) process.exit(1); closing = true; void app.close().then(() => process.exit(0)); });
} else {
  const db = new Db(data);
  try {
    if (command === 'backup') {
      if (!words[1]) stop('Say where to put the copy: wikeep backup <folder>');
      const r = backup(db, resolve(words[1]!));
      console.log(`Saved a copy to ${resolve(words[1]!)} (${Math.ceil(r.bytes / 1024)} KB of pages, ${r.files} files).\nTo use it, start Wikeep with --data ${resolve(words[1]!)}`);
    } else if (command === 'export') {
      if (!words[1]) stop('Say where to put the files: wikeep export <folder>');
      const dir = resolve(words[1]!);
      mkdirSync(dir, { recursive: true });
      const files = new Files(db, new Access(db));
      let count = 0;
      const used = new Set<string>();
      for (const s of db.all<any>('SELECT id, name FROM spaces ORDER BY position')) {
        let name = s.name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').trim() || 'Space';
        if (used.has(name.toLowerCase())) name += ` ${s.id}`;
        used.add(name.toLowerCase());
        const tree = exportSpace(db, files, s.id);
        count += Object.keys(tree).filter((k) => k.endsWith('.md')).length;
        writeTree(tree, join(dir, name));
      }
      console.log(`Wrote ${count} pages to ${dir}`);
    } else if (command === 'password') {
      const user = db.get<any>('SELECT id, email FROM users WHERE email = ?', words[1] ?? '');
      if (!user) stop('No one has that email address.');
      const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
      process.stdout.write(`New password for ${user.email}: `);
      const [line] = await Promise.race([new Promise<string[]>((r) => rl.once('line', (l) => r([l]))), new Promise<string[]>((r) => rl.once('close', () => r([''])))]);
      rl.close();
      let password = '';
      try { password = goodPassword(line); } catch (e) { stop((e as Error).message); }
      db.run('UPDATE users SET password = ?, disabled = 0, totp = NULL WHERE id = ?', await hashPassword(password), user.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', user.id);
      log(db, null, 'password.reset', user.email);
      console.log('Done. They are signed out everywhere and can sign in with the new password.');
    } else stop(`There is no command called "${command}". Run "wikeep --help" to see them all.`);
  } finally { db.close(); }
}
