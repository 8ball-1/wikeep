import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { Access, type Actor, Fail, People, SESSION_DAYS, checkPassword, goodEmail, goodPassword, goodText, hashPassword, log, notFound, secret, sha } from './core.ts';
import { type Db, newId } from './db.ts';
import { Files, exportSpace, importZip, zip } from './files.ts';
import { Live } from './live.ts';
import { Mcp } from './mcp.ts';
import { type Event, Pages } from './pages.ts';
import { WELCOME } from './welcome.ts';
import { setTask } from '../shared/text.ts';

export interface Options {
  publicDir: string;
  version: string;
  /** The address people use, such as https://wiki.example.com. Needed behind a proxy. */
  publicUrl?: string;
  trustProxy?: boolean;
  maxUploadMb?: number;
}
interface Ctx { req: IncomingMessage; res: ServerResponse; url: URL; p: string[]; actor: Actor; ip: string; base: string }
type Handler = (c: Ctx) => unknown | Promise<unknown>;

const DAY = 86_400_000;
const COOKIE = 'quillhouse';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function createApp(db: Db, opts: Options) {
  const access = new Access(db);
  const people = new People(db);
  const live = new Live(db, access);
  const pages = new Pages(db, access, live);
  const files = new Files(db, access);
  const mcp = new Mcp(db, access, pages, live, opts.version);
  const maxUpload = (opts.maxUploadMb ?? 50) * 1024 * 1024;
  if (!db.setting('key')) db.setSetting('key', randomBytes(32).toString('hex'));
  const signingKey = db.setting('key')!;

  // ---------- first start ----------
  const empty = () => !db.get('SELECT 1 FROM users LIMIT 1');
  /** Only someone who can see the server's own output can claim a brand-new wiki. */
  const setupCode = secret().slice(0, 12);

  // ---------- telling open browsers about changes ----------
  const streams = new Set<{ res: ServerResponse; userId: string }>();
  pages.emit = (e: Event) => {
    if (e.type === 'tree' || e.type === 'spaces') live.recheck((id) => people.byId(id));
    for (const s of streams) {
      const user = people.byId(s.userId);
      if (!user || user.disabled) { s.res.end(); continue; }
      if (e.type === 'notices' ? e.user !== user.id : e.type !== 'spaces' && !access.space(user, e.space)) continue;
      s.res.write(`data: ${JSON.stringify(e)}\n\n`);
    }
  };
  const pulse = setInterval(() => { for (const s of streams) s.res.write(':\n\n'); }, 25_000);
  pulse.unref();
  const reminder = setInterval(() => pages.remind(), 3_600_000);
  reminder.unref();
  const firstReminder = setTimeout(() => pages.remind(), 5_000);
  firstReminder.unref();

  // ---------- limits on guessing ----------
  const tries = new Map<string, { n: number; until: number }>();
  const limit = (key: string, max: number, ms = 15 * 60_000) => {
    const now = Date.now();
    if (tries.size > 10_000) for (const [k, v] of tries) if (v.until < now) tries.delete(k);
    const t = tries.get(key);
    if (!t || t.until < now) { tries.set(key, { n: 1, until: now + ms }); return; }
    if (++t.n > max) throw new Fail(429, 'Too many tries. Wait 15 minutes, then try again.');
  };

  // ---------- request helpers ----------
  const read = (req: IncomingMessage, max: number) => new Promise<Buffer>((done, fail) => {
    if (Number(req.headers['content-length'] ?? 0) > max) return fail(new Fail(413, `That is too large. The limit is ${Math.floor(max / 1048576)} MB.`));
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (d: Buffer) => { size += d.length; if (size > max) { fail(new Fail(413, `That is too large. The limit is ${Math.floor(max / 1048576)} MB.`)); req.destroy(); } else parts.push(d); });
    req.on('end', () => done(Buffer.concat(parts)));
    req.on('error', fail);
  });
  const json = async (c: Ctx): Promise<any> => {
    const raw = await read(c.req, 8 * 1024 * 1024);
    if (!raw.length) return {};
    if (!/^application\/json\b/i.test(c.req.headers['content-type'] ?? '')) throw new Fail(415, 'Send JSON.');
    let v: unknown;
    try { v = JSON.parse(raw.toString('utf8')); } catch { throw new Fail(400, 'That is not valid JSON.'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Fail(400, 'Send a JSON object.');
    return v;
  };
  const cookies = (req: IncomingMessage) => Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
  const isHttps = (req: IncomingMessage) => opts.publicUrl?.startsWith('https:') || (opts.trustProxy && String(req.headers['x-forwarded-proto']).split(',')[0] === 'https');
  const setCookie = (c: Ctx, name: string, value: string, days: number) => c.res.appendHeader('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(days * 86400)}${isHttps(c.req) ? '; Secure' : ''}`);
  const baseUrl = (req: IncomingMessage) => opts.publicUrl?.replace(/\/+$/, '') ?? `${isHttps(req) ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
  const sameSite = (req: IncomingMessage) => {
    const origin = req.headers.origin;
    if (!origin) return req.headers['sec-fetch-site'] === undefined || ['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']));
    try { return new URL(origin).host === new URL(baseUrl(req)).host; } catch { return false; }
  };
  const identify = (req: IncomingMessage): Actor | null => {
    const key = /^Bearer (qh_\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (key) { const t = people.fromKey(key); return t ? { user: t.user, via: 'api', scope: t.scope } : null; }
    const session = cookies(req)[COOKIE];
    const user = session && people.fromSession(session);
    return user ? { user, via: 'web', scope: 'full' } : null;
  };
  const full = (a: Actor) => { if (a.scope !== 'full') throw new Fail(403, 'Access keys cannot do that. Sign in instead.'); };
  const signIn = (c: Ctx, userId: string) => setCookie(c, COOKIE, people.startSession(userId), SESSION_DAYS);
  const flag = (v: unknown) => v === true;

  // ---------- routes ----------
  const routes: { method: string; test: RegExp; open: boolean; run: Handler }[] = [];
  const on = (method: string, path: string, run: Handler, open = false) => routes.push({ method, test: new RegExp(`^${path.replace(/:\w+/g, '([A-Za-z0-9_-]+)')}$`), open, run });
  const anyone = (method: string, path: string, run: Handler) => on(method, path, run, true);

  anyone('GET', '/healthz', () => { db.get('SELECT 1'); return { ok: true }; });

  anyone('GET', '/api/me', (c) => {
    if (empty()) return { setup: true };
    const a = identify(c.req);
    const team = db.setting('team') ?? 'Quillhouse';
    if (!a) return { team, signedOut: true };
    const levels = access.spaces(a.user);
    return {
      team, version: opts.version, user: { ...a.user, disabled: undefined }, base: baseUrl(c.req), maxUpload,
      spaces: db.all<any>('SELECT id, name, icon, about, private, team_role FROM spaces ORDER BY position, name').filter((s) => levels.has(s.id)).map((s) => ({ id: s.id, name: s.name, icon: s.icon, about: s.about, private: !!s.private, teamRole: s.team_role, level: levels.get(s.id) })),
      unread: db.get<{ c: number }>('SELECT count(*) c FROM notices WHERE user_id = ? AND read = 0', a.user.id)!.c,
    };
  });

  anyone('POST', '/api/setup', async (c) => {
    limit(`setup:${c.ip}`, 10);
    const b = await json(c);
    if (!empty()) throw new Fail(409, 'This wiki is already set up. Sign in instead.');
    if (String(b.code ?? '') !== setupCode) throw new Fail(403, 'That setup code is not right. Copy the full link from the window where Quillhouse is running.');
    const [email, name, team] = [goodEmail(b.email), goodText(b.name, 'Your name', 60), goodText(b.team, 'Team name', 60)];
    const password = await hashPassword(goodPassword(b.password));
    const user = db.tx(() => {
      if (!empty()) throw new Fail(409, 'This wiki is already set up. Sign in instead.');
      const u = people.add(email, name, password, 'owner');
      db.setSetting('team', team);
      const space = newId(8);
      db.run('INSERT INTO spaces (id, name, icon, about, created_at) VALUES (?, ?, ?, ?, ?)', space, 'Team', '🏡', 'Things everyone should know', Date.now());
      db.run('INSERT INTO space_members VALUES (?, ?, ?)', space, u.id, 'manage');
      const actor: Actor = { user: u, via: 'web', scope: 'full' };
      const ids: Record<string, string> = {};
      for (const p of WELCOME) {
        ids[p.key] = pages.create(actor, { space, parent: p.under ? ids[p.under] : null, title: p.title, icon: p.icon, template: p.template, body: p.body.replace(/\{(\w+)\}/g, (m, k) => (ids[k] ? `/p/${ids[k]}` : m)) });
      }
      return u;
    });
    signIn(c, user.id);
    return { ok: true };
  });

  anyone('POST', '/api/login', async (c) => {
    const b = await json(c);
    const email = goodEmail(b.email);
    limit(`login:${c.ip}`, 30);
    limit(`login:${c.ip}:${email.toLowerCase()}`, 10);
    limit(`login:${email.toLowerCase()}`, 200);
    const row = db.get<any>('SELECT id, password, disabled FROM users WHERE email = ?', email);
    // Check a password even when the account does not exist, so the reply takes the same time either way.
    const ok = await checkPassword(String(b.password ?? ''), row?.password ?? 's1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    if (!row || !ok || row.disabled) { log(db, null, 'login.failed', email, c.ip); throw new Fail(401, 'That email and password do not match.'); }
    tries.delete(`login:${c.ip}:${email.toLowerCase()}`);
    log(db, { user: { id: row.id } }, 'login', '', c.ip);
    signIn(c, row.id);
    return { ok: true };
  });
  anyone('POST', '/api/logout', (c) => {
    const t = cookies(c.req)[COOKIE];
    if (t) db.run('DELETE FROM sessions WHERE hash = ?', sha(t));
    setCookie(c, COOKIE, '', 0);
    return { ok: true };
  });

  const invite = (token: string) => {
    const i = db.get<any>('SELECT i.id, i.role, u.name by_name FROM invites i JOIN users u ON u.id = i.created_by WHERE i.hash = ? AND i.expires_at > ?', sha(token), Date.now());
    if (!i) throw new Fail(404, 'This invite has expired or was already used. Ask for a new one.');
    return i;
  };
  anyone('GET', '/api/invite/:token', (c) => { limit(`invite:${c.ip}`, 60); const i = invite(c.p[0]!); return { team: db.setting('team'), role: i.role, from: i.by_name }; });
  anyone('POST', '/api/invite/:token', async (c) => {
    limit(`invite:${c.ip}`, 60);
    const b = await json(c);
    invite(c.p[0]!);
    const [email, name] = [goodEmail(b.email), goodText(b.name, 'Your name', 60)];
    const password = await hashPassword(goodPassword(b.password));
    const user = db.tx(() => {
      const i = invite(c.p[0]!);
      const u = people.add(email, name, password, i.role);
      db.run('DELETE FROM invites WHERE id = ?', i.id);
      return u;
    });
    log(db, { user }, 'person.joined', user.email, c.ip);
    signIn(c, user.id);
    return { ok: true };
  });

  on('PATCH', '/api/me', async (c) => {
    full(c.actor);
    const b = await json(c);
    const me = c.actor.user;
    if (b.name !== undefined) db.run('UPDATE users SET name = ? WHERE id = ?', goodText(b.name, 'Your name', 60), me.id);
    if (b.color !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(b.color)) throw new Fail(400, 'Choose a color.'); db.run('UPDATE users SET color = ? WHERE id = ?', b.color, me.id); }
    if (b.password !== undefined) {
      limit(`password:${me.id}`, 10);
      if (!(await checkPassword(String(b.current ?? ''), db.get<any>('SELECT password FROM users WHERE id = ?', me.id)!.password))) throw new Fail(403, 'Your current password is not right.');
      db.run('UPDATE users SET password = ? WHERE id = ?', await hashPassword(goodPassword(b.password)), me.id);
      db.run('DELETE FROM sessions WHERE user_id = ?', me.id);
      live.dropUser(me.id);
      log(db, c.actor, 'password.changed', '', c.ip);
      signIn(c, me.id);
    }
    return { ok: true };
  });

  // people
  on('GET', '/api/people', (c) => {
    const everyone = c.actor.user.role !== 'guest';
    const admin = c.actor.user.role === 'owner' || c.actor.user.role === 'admin';
    return db.all<any>('SELECT id, name, email, color, role, disabled FROM users ORDER BY name COLLATE NOCASE').filter((u) => admin || !u.disabled)
      .filter((u) => everyone || u.id === c.actor.user.id || [...access.spaces(c.actor.user).keys()].some((s) => pages.canSee(u.id, s)))
      .map((u) => ({ id: u.id, name: u.name, color: u.color, role: u.role, ...(everyone ? { email: u.email } : {}), ...(admin ? { disabled: !!u.disabled } : {}) }));
  });
  on('PATCH', '/api/people/:id', async (c) => {
    access.admin(c.actor);
    const b = await json(c);
    const them = people.byId(c.p[0]!);
    if (!them) throw notFound('That person');
    if (them.id === c.actor.user.id) throw new Fail(400, 'You cannot change your own role. Ask another admin.');
    if (them.role === 'owner') throw new Fail(403, 'The owner cannot be changed.');
    if (b.role !== undefined) {
      if (!['admin', 'member', 'guest'].includes(b.role)) throw new Fail(400, 'Choose admin, member or guest.');
      if ((b.role === 'admin' || them.role === 'admin') && c.actor.user.role !== 'owner') throw new Fail(403, 'Only the owner can add or remove admins.');
      db.run('UPDATE users SET role = ? WHERE id = ?', b.role, them.id);
      log(db, c.actor, 'person.role', `${them.email}: ${them.role} to ${b.role}`, c.ip);
    }
    if (b.disabled !== undefined) {
      if (them.role === 'admin' && c.actor.user.role !== 'owner') throw new Fail(403, 'Only the owner can add or remove admins.');
      db.run('UPDATE users SET disabled = ? WHERE id = ?', flag(b.disabled) ? 1 : 0, them.id);
      if (flag(b.disabled)) { db.run('DELETE FROM sessions WHERE user_id = ?', them.id); live.dropUser(them.id); }
      log(db, c.actor, flag(b.disabled) ? 'person.removed' : 'person.returned', them.email, c.ip);
    }
    pages.emit({ type: 'spaces' });
    return { ok: true };
  });
  on('GET', '/api/invites', (c) => { access.admin(c.actor); return db.all('SELECT i.id, i.role, i.created_at at, i.expires_at expires, u.name by FROM invites i JOIN users u ON u.id = i.created_by WHERE i.expires_at > ? ORDER BY i.created_at DESC', Date.now()); });
  on('POST', '/api/invites', async (c) => {
    access.admin(c.actor);
    const b = await json(c);
    if (!['admin', 'member', 'guest'].includes(b.role)) throw new Fail(400, 'Choose admin, member or guest.');
    if (b.role === 'admin' && c.actor.user.role !== 'owner') throw new Fail(403, 'Only the owner can add or remove admins.');
    const token = secret();
    db.run('INSERT INTO invites VALUES (?, ?, ?, ?, ?, ?)', newId(), sha(token), b.role, c.actor.user.id, Date.now(), Date.now() + 7 * DAY);
    log(db, c.actor, 'invite.created', b.role, c.ip);
    return { link: `${c.base}/join/${token}` };
  });
  on('DELETE', '/api/invites/:id', (c) => { access.admin(c.actor); db.run('DELETE FROM invites WHERE id = ?', c.p[0]!); return { ok: true }; });
  on('PATCH', '/api/team', async (c) => { access.admin(c.actor); db.setSetting('team', goodText((await json(c)).name, 'Team name', 60)); return { ok: true }; });
  on('GET', '/api/activity', (c) => { access.admin(c.actor); return db.all('SELECT a.at, a.action, a.detail, a.ip, u.name who FROM activity a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300'); });

  // access keys
  on('GET', '/api/keys', (c) => { full(c.actor); return db.all('SELECT id, name, scope, created_at at, used_at used FROM tokens WHERE user_id = ? ORDER BY created_at DESC', c.actor.user.id); });
  on('POST', '/api/keys', async (c) => {
    full(c.actor);
    const b = await json(c);
    if (!['read', 'suggest', 'write'].includes(b.scope)) throw new Fail(400, 'Choose what the key may do.');
    const key = secret('qh_');
    db.run('INSERT INTO tokens (id, user_id, name, hash, scope, created_at) VALUES (?, ?, ?, ?, ?, ?)', newId(), c.actor.user.id, goodText(b.name, 'Name', 60), sha(key), b.scope, Date.now());
    log(db, c.actor, 'key.created', `${b.name} (${b.scope})`, c.ip);
    return { key };
  });
  on('DELETE', '/api/keys/:id', (c) => { full(c.actor); db.run('DELETE FROM tokens WHERE id = ? AND user_id = ?', c.p[0]!, c.actor.user.id); log(db, c.actor, 'key.removed', '', c.ip); return { ok: true }; });

  // spaces
  on('POST', '/api/spaces', async (c) => {
    full(c.actor);
    if (c.actor.user.role === 'guest') throw new Fail(403, 'Guests cannot create spaces.');
    const b = await json(c);
    const id = newId(8);
    db.tx(() => {
      const last = db.get<{ m: number | null }>('SELECT max(position) m FROM spaces')!.m ?? 0;
      db.run('INSERT INTO spaces (id, name, icon, about, private, team_role, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, goodText(b.name, 'Space name', 60), String(b.icon ?? '').slice(0, 16), String(b.about ?? '').slice(0, 200), flag(b.private) ? 1 : 0, b.teamRole === 'view' ? 'view' : 'edit', last + 1, Date.now());
      db.run('INSERT INTO space_members VALUES (?, ?, ?)', id, c.actor.user.id, 'manage');
    });
    log(db, c.actor, 'space.created', b.name, c.ip);
    pages.emit({ type: 'spaces' });
    return { id };
  });
  on('PATCH', '/api/spaces/:id', async (c) => {
    const id = c.p[0]!;
    access.needSpace(c.actor, id, 3);
    const b = await json(c);
    if (b.name !== undefined) db.run('UPDATE spaces SET name = ? WHERE id = ?', goodText(b.name, 'Space name', 60), id);
    if (b.icon !== undefined) db.run('UPDATE spaces SET icon = ? WHERE id = ?', String(b.icon).slice(0, 16), id);
    if (b.about !== undefined) db.run('UPDATE spaces SET about = ? WHERE id = ?', String(b.about).slice(0, 200), id);
    if (b.teamRole !== undefined) db.run('UPDATE spaces SET team_role = ? WHERE id = ?', b.teamRole === 'view' ? 'view' : 'edit', id);
    if (b.private !== undefined) {
      db.tx(() => {
        // Whoever makes a space private must still be able to open it.
        db.run("INSERT INTO space_members VALUES (?, ?, 'manage') ON CONFLICT DO UPDATE SET role = 'manage'", id, c.actor.user.id);
        db.run('UPDATE spaces SET private = ? WHERE id = ?', flag(b.private) ? 1 : 0, id);
      });
      log(db, c.actor, flag(b.private) ? 'space.private' : 'space.open', id, c.ip);
    }
    pages.emit({ type: 'spaces' });
    return { ok: true };
  });
  on('DELETE', '/api/spaces/:id', async (c) => {
    const id = c.p[0]!;
    access.needSpace(c.actor, id, 3);
    const name = db.get<any>('SELECT name FROM spaces WHERE id = ?', id)!.name;
    if ((await json(c)).name !== name) throw new Fail(400, 'Type the name of the space to delete it.');
    const gone = db.all<{ id: string }>('SELECT f.id FROM files f JOIN pages p ON p.id = f.page_id WHERE p.space_id = ?', id).map((f) => f.id);
    db.run('DELETE FROM spaces WHERE id = ?', id);
    files.remove(gone);
    log(db, c.actor, 'space.deleted', name, c.ip);
    pages.emit({ type: 'spaces' });
    return { ok: true };
  });
  on('GET', '/api/spaces/:id/members', (c) => {
    access.needSpace(c.actor, c.p[0]!, 1);
    return db.all('SELECT u.id, u.name, u.color, u.role team, m.role FROM space_members m JOIN users u ON u.id = m.user_id WHERE m.space_id = ? AND u.disabled = 0 ORDER BY u.name COLLATE NOCASE', c.p[0]!);
  });
  on('PUT', '/api/spaces/:id/members/:user', async (c) => {
    const [id, userId] = c.p as [string, string];
    access.needSpace(c.actor, id, 3);
    const { role } = await json(c);
    const them = people.byId(userId);
    if (!them || them.disabled) throw notFound('That person');
    if (role === null) db.run('DELETE FROM space_members WHERE space_id = ? AND user_id = ?', id, userId);
    else {
      if (!['view', 'edit', 'manage'].includes(role)) throw new Fail(400, 'Choose view, edit or manage.');
      if (role === 'manage' && them.role === 'guest') throw new Fail(400, 'Guests cannot manage spaces.');
      db.run('INSERT INTO space_members VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET role = excluded.role', id, userId, role);
    }
    if (!db.get("SELECT 1 FROM space_members WHERE space_id = ? AND role = 'manage'", id)) {
      db.run("INSERT INTO space_members VALUES (?, ?, 'manage') ON CONFLICT DO UPDATE SET role = 'manage'", id, c.actor.user.id);
      throw new Fail(400, 'A space needs at least one person who manages it.');
    }
    log(db, c.actor, 'space.member', `${them.email}: ${role ?? 'removed'}`, c.ip);
    pages.emit({ type: 'spaces' });
    return { ok: true };
  });
  on('GET', '/api/spaces/:id/tree', (c) => pages.tree(c.actor, c.p[0]!));
  on('GET', '/api/spaces/:id/trash', (c) => pages.trashed(c.actor, c.p[0]!));
  on('GET', '/api/spaces/:id/export', (c) => {
    access.needSpace(c.actor, c.p[0]!, 1);
    const name = db.get<any>('SELECT name FROM spaces WHERE id = ?', c.p[0]!)!.name;
    const data = zip(exportSpace(db, files, c.p[0]!));
    log(db, c.actor, 'space.exported', name, c.ip);
    c.res.writeHead(200, { 'content-type': 'application/zip', 'content-length': data.length, 'content-disposition': `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(name)}.zip` }).end(data);
  });
  on('POST', '/api/spaces/:id/import', async (c) => {
    access.needSpace(c.actor, c.p[0]!, 2);
    return importZip(db, pages, files, { ...c.actor, via: 'import' }, c.p[0]!, c.url.searchParams.get('parent'), await read(c.req, Math.max(maxUpload, 500 * 1024 * 1024)));
  });

  // pages
  on('POST', '/api/pages', async (c) => { const b = await json(c); return { id: pages.create(c.actor, { space: String(b.space ?? ''), parent: b.parent, title: b.title, body: typeof b.body === 'string' ? b.body : '', icon: typeof b.icon === 'string' ? b.icon : '', from: b.from }) }; });
  on('GET', '/api/pages/:id', (c) => { const p = pages.read(c.actor, c.p[0]!); if (c.actor.via === 'web' && !p.trashedAt) pages.visited(c.actor, p.id); return p; });
  on('PATCH', '/api/pages/:id', async (c) => { pages.details(c.actor, c.p[0]!, await json(c)); return { ok: true }; });
  on('PUT', '/api/pages/:id/body', async (c) => { const b = await json(c); if (typeof b.body !== 'string') throw new Fail(400, 'Send the page text as "body".'); pages.write(c.actor, c.p[0]!, () => b.body, typeof b.note === 'string' ? b.note.slice(0, 500) : ''); return { ok: true }; });
  on('POST', '/api/pages/:id/task', async (c) => {
    const b = await json(c);
    pages.write(c.actor, c.p[0]!, (now) => { const next = setTask(now, Number(b.index), flag(b.on)); if (next === null) throw new Fail(409, 'The page has changed since you opened it. Try again.'); return next; });
    return { ok: true };
  });
  on('POST', '/api/pages/:id/move', async (c) => { const b = await json(c); pages.move(c.actor, c.p[0]!, { space: b.space, parent: b.parent ?? null, before: b.before ?? null }); return { ok: true }; });
  on('DELETE', '/api/pages/:id', (c) => { pages.trash(c.actor, c.p[0]!); return { ok: true }; });
  on('POST', '/api/pages/:id/restore', (c) => { pages.restore(c.actor, c.p[0]!); return { ok: true }; });
  on('DELETE', '/api/pages/:id/forever', (c) => { full(c.actor); files.remove(pages.erase(c.actor, c.p[0]!)); return { ok: true }; });
  on('POST', '/api/pages/:id/check', (c) => { pages.stamp(c.actor, c.p[0]!); return { ok: true }; });
  on('PUT', '/api/pages/:id/star', async (c) => {
    access.page(c.actor, c.p[0]!);
    if (flag((await json(c)).on)) db.run('INSERT OR IGNORE INTO stars VALUES (?, ?)', c.actor.user.id, c.p[0]!); else db.run('DELETE FROM stars WHERE user_id = ? AND page_id = ?', c.actor.user.id, c.p[0]!);
    return { ok: true };
  });
  on('GET', '/api/pages/:id/history', (c) => pages.history(c.actor, c.p[0]!));
  on('GET', '/api/pages/:id/history/:rev', (c) => pages.version(c.actor, c.p[0]!, Number(c.p[1])));
  on('POST', '/api/pages/:id/history/:rev', (c) => { pages.goBack(c.actor, c.p[0]!, Number(c.p[1])); return { ok: true }; });
  on('POST', '/api/pages/:id/files', async (c) => {
    access.page(c.actor, c.p[0]!, 2);
    return files.add(c.actor, c.p[0]!, c.url.searchParams.get('name') ?? 'file', await read(c.req, maxUpload));
  });
  on('GET', '/api/pages/:id/comments', (c) => pages.comments(c.actor, c.p[0]!));
  on('POST', '/api/pages/:id/comments', async (c) => ({ id: pages.comment(c.actor, c.p[0]!, await json(c)) }));
  on('PATCH', '/api/comments/:id', async (c) => { pages.changeComment(c.actor, c.p[0]!, await json(c)); return { ok: true }; });
  on('DELETE', '/api/comments/:id', (c) => { pages.changeComment(c.actor, c.p[0]!, null); return { ok: true }; });
  on('GET', '/api/pages/:id/suggestions', (c) => pages.suggestions(c.actor, c.p[0]!));
  on('POST', '/api/pages/:id/suggestions', async (c) => { const b = await json(c); if (typeof b.body !== 'string') throw new Fail(400, 'Send the page text as "body".'); return { id: pages.suggest(c.actor, { page: c.p[0]!, body: b.body, note: b.note }) }; });
  on('POST', '/api/suggestions/:id/:decision', (c) => { if (c.p[1] !== 'accept' && c.p[1] !== 'decline') throw notFound('That suggestion'); return { page: pages.decide(c.actor, c.p[0]!, c.p[1] === 'accept') }; });

  // finding things
  on('GET', '/api/search', (c) => { const q = c.url.searchParams; return pages.search(c.actor, q.get('q') ?? '', { space: q.get('space') ?? undefined, tag: q.get('tag') ?? undefined, limit: Number(q.get('limit')) || 20 }); });
  on('GET', '/api/home', (c) => pages.home(c.actor));
  on('GET', '/api/care', (c) => pages.care(c.actor));
  on('GET', '/api/templates', (c) => {
    const ok = access.spaces(c.actor.user);
    return db.all<any>('SELECT id, title, icon, space_id FROM pages WHERE is_template = 1 AND trashed_at IS NULL ORDER BY title').filter((t) => ok.has(t.space_id)).map((t) => ({ id: t.id, title: t.title, icon: t.icon }));
  });
  on('GET', '/api/notices', (c) => pages.notices(c.actor.user));
  on('POST', '/api/notices/read', (c) => { db.run('UPDATE notices SET read = 1 WHERE user_id = ?', c.actor.user.id); return { ok: true }; });
  on('GET', '/api/stream', (c) => {
    full(c.actor);
    c.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    c.res.write('retry: 2000\n\n');
    const s = { res: c.res, userId: c.actor.user.id };
    streams.add(s);
    c.req.on('close', () => streams.delete(s));
  });

  // public links
  on('GET', '/api/pages/:id/shares', (c) => {
    access.page(c.actor, c.p[0]!, 2);
    return db.all<any>('SELECT s.id, s.subpages, s.password, s.expires_at expires, s.created_at at, u.name by FROM shares s LEFT JOIN users u ON u.id = s.created_by WHERE s.page_id = ? AND (s.expires_at IS NULL OR s.expires_at > ?) ORDER BY s.created_at DESC', c.p[0]!, Date.now()).map((s) => ({ ...s, subpages: !!s.subpages, password: !!s.password, link: `${c.base}/s/${s.id}` }));
  });
  on('POST', '/api/pages/:id/shares', async (c) => {
    full(c.actor);
    const page = access.page(c.actor, c.p[0]!, 2);
    const b = await json(c);
    const days = b.days ? Number(b.days) : null;
    if (days !== null && !(days > 0 && days <= 3650)) throw new Fail(400, 'Choose between 1 and 3650 days.');
    const password = b.password ? await hashPassword(goodText(b.password, 'Password', 200, 4)) : null;
    const id = secret().slice(0, 24);
    db.run('INSERT INTO shares VALUES (?, ?, ?, ?, ?, ?, ?)', id, page.id, flag(b.subpages) ? 1 : 0, password, days ? Date.now() + days * DAY : null, c.actor.user.id, Date.now());
    log(db, c.actor, 'share.created', page.title, c.ip);
    return { link: `${c.base}/s/${id}` };
  });
  on('DELETE', '/api/shares/:id', (c) => {
    full(c.actor);
    const s = db.get<any>('SELECT page_id FROM shares WHERE id = ?', c.p[0]!);
    if (!s) throw notFound('That link');
    const page = access.page(c.actor, s.page_id, 2, true);
    db.run('DELETE FROM shares WHERE id = ?', c.p[0]!);
    log(db, c.actor, 'share.removed', page.title, c.ip);
    return { ok: true };
  });

  const shareProof = (s: any) => createHmac('sha256', signingKey).update(`${s.id}:${s.password}`).digest('base64url');
  const openShare = (req: IncomingMessage, id: string, checkLock = true) => {
    const s = db.get<any>('SELECT s.*, p.space_id FROM shares s JOIN pages p ON p.id = s.page_id WHERE s.id = ? AND (s.expires_at IS NULL OR s.expires_at > ?) AND p.trashed_at IS NULL', id, Date.now());
    if (!s) throw new Fail(404, 'This link has expired or was turned off.');
    if (checkLock && s.password) {
      const given = Buffer.from(cookies(req)[`qs_${id}`] ?? '');
      const want = Buffer.from(shareProof(s));
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw new Fail(401, 'This page needs a password.');
    }
    return s;
  };
  const inShare = (s: any, pageId: string) => pageId === s.page_id || (!!s.subpages && !!db.get('WITH RECURSIVE d(id) AS (SELECT ? UNION SELECT p.id FROM pages p JOIN d ON p.parent_id = d.id WHERE p.trashed_at IS NULL) SELECT 1 FROM d WHERE id = ?', s.page_id, pageId));
  anyone('GET', '/api/shared/:id', (c) => {
    limit(`shared:${c.ip}`, 600);
    const s = openShare(c.req, c.p[0]!);
    const id = c.url.searchParams.get('page') || s.page_id;
    if (!inShare(s, id)) throw notFound();
    const p = db.get<any>('SELECT id, title, icon, updated_at FROM pages WHERE id = ? AND trashed_at IS NULL', id);
    if (!p) throw notFound();
    const tree = s.subpages ? db.all<any>('WITH RECURSIVE d(id) AS (SELECT ? UNION SELECT p.id FROM pages p JOIN d ON p.parent_id = d.id WHERE p.trashed_at IS NULL) SELECT p.id, p.title, p.icon, p.parent_id parent FROM pages p JOIN d ON d.id = p.id ORDER BY p.position, p.n', s.page_id).map((x) => ({ ...x, parent: x.id === s.page_id ? null : x.parent })) : [];
    return { team: db.setting('team'), root: s.page_id, tree, page: { id: p.id, title: p.title, icon: p.icon, updatedAt: p.updated_at, body: live.text(p.id) } };
  });
  anyone('POST', '/api/shared/:id', async (c) => {
    limit(`share:${c.p[0]}:${c.ip}`, 10);
    limit(`share:${c.p[0]}`, 100);
    const s = openShare(c.req, c.p[0]!, false);
    if (s.password && !(await checkPassword(String((await json(c)).password ?? ''), s.password))) throw new Fail(401, 'That password is not right.');
    if (s.password) setCookie(c, `qs_${s.id}`, shareProof(s), 1);
    return { ok: true };
  });

  const sendFile = (c: Ctx, id: string) => {
    const f = files.info(id)!;
    if (!files.exists(id)) throw notFound('That file');
    const inline = /^(image|video|audio)\//.test(f.type) || f.type === 'application/pdf';
    const headers: Record<string, string | number> = {
      'content-type': f.type, 'cache-control': 'private, max-age=31536000, immutable', 'accept-ranges': 'bytes',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      // A file someone uploaded must never be able to run code as this site.
      'content-security-policy': f.type === 'application/pdf' ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'" : "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'",
    };
    if (c.req.headers['if-none-match'] === `"${id}"`) { c.res.writeHead(304).end(); return; }
    headers.etag = `"${id}"`;
    c.res.writeHead(200, { ...headers, 'content-length': f.size });
    files.open(id).on('error', () => c.res.destroy()).pipe(c.res);
  };
  on('GET', '/files/:id/.*', (c) => { const f = files.info(c.p[0]!); if (!f) throw notFound('That file'); access.page(c.actor, f.page_id, 1, true); sendFile(c, f.id); });
  anyone('GET', '/s/:share/files/:id/.*', (c) => { const s = openShare(c.req, c.p[0]!); const f = files.info(c.p[1]!); if (!f || !inShare(s, f.page_id)) throw notFound('That file'); sendFile(c, f.id); });

  anyone('POST', '/mcp', async (c) => {
    const a = identify(c.req);
    if (!a || a.via !== 'api') {
      limit(`mcp:${c.ip}`, 300);
      c.res.setHeader('www-authenticate', 'Bearer');
      throw new Fail(401, 'Send an access key from Settings as "Authorization: Bearer <key>".');
    }
    let msg: unknown;
    try { msg = JSON.parse((await read(c.req, 8 * 1024 * 1024)).toString('utf8')); } catch (e) { if (e instanceof Fail) throw e; msg = null; }
    const out = mcp.handle({ ...a, via: 'ai' }, c.req.headers, msg, c.base);
    if (out.body) c.res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body)); else c.res.writeHead(out.status).end();
  });
  for (const m of ['GET', 'DELETE']) anyone(m, '/mcp', (c) => { c.res.writeHead(405, { allow: 'POST' }).end(); });

  // ---------- the app's own files ----------
  const packed = new Map<string, { type: string; raw: Buffer; br?: Buffer; gz?: Buffer }>();
  const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
  const asset = (path: string) => {
    let a = packed.get(path);
    if (!a) {
      const file = normalize(join(opts.publicDir, path));
      if (!file.startsWith(normalize(opts.publicDir) + sep) || !existsSync(file) || !statSync(file).isFile()) return null;
      const raw = readFileSync(file);
      const type = MIME[extname(file)] ?? 'application/octet-stream';
      a = { type, raw };
      if (/text|json|svg/.test(type) && raw.length > 1000) {
        a.br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
        a.gz = gzipSync(raw);
      }
      packed.set(path, a);
    }
    return a;
  };
  const sendAsset = (req: IncomingMessage, res: ServerResponse, path: string, forever: boolean) => {
    const a = asset(path);
    if (!a) return false;
    const accepts = String(req.headers['accept-encoding'] ?? '');
    const [body, coding] = a.br && /\bbr\b/.test(accepts) ? [a.br, 'br'] : a.gz && /\bgzip\b/.test(accepts) ? [a.gz, 'gzip'] : [a.raw, ''];
    res.writeHead(200, { 'content-type': a.type, 'content-length': body.length, vary: 'accept-encoding', 'cache-control': forever ? 'public, max-age=31536000, immutable' : 'no-cache', ...(coding ? { 'content-encoding': coding } : {}) });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };

  const ipOf = (req: IncomingMessage) => (opts.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()) || req.socket.remoteAddress || '';

  async function answer(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', CSP);
    if (isHttps(req)) res.setHeader('strict-transport-security', 'max-age=31536000');
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { res.writeHead(400).end(); return; }
    const method = req.method ?? 'GET';
    const isApi = url.pathname.startsWith('/api/') || url.pathname === '/mcp';
    try {
      if (method !== 'GET' && method !== 'HEAD' && !sameSite(req)) throw new Fail(403, 'That request came from another website.');
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.test.exec(url.pathname);
        if (!m) continue;
        const actor = r.open ? null : identify(req);
        if (!r.open && !actor) throw new Fail(401, 'Sign in to continue.');
        if (actor?.scope === 'read' && method !== 'GET') throw new Fail(403, 'This access key can only read.');
        const out = await r.run({ req, res, url, p: m.slice(1), actor: actor!, ip: ipOf(req), base: baseUrl(req) });
        if (!res.headersSent && !res.writableEnded) {
          const body = JSON.stringify(out ?? { ok: true });
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body);
        }
        return;
      }
      if (isApi) throw new Fail(404, 'There is nothing at this address.');
      if (method !== 'GET' && method !== 'HEAD') throw new Fail(405, 'That does not work here.');
      if (url.pathname !== '/' && url.pathname !== '/index.html' && sendAsset(req, res, url.pathname.slice(1), url.pathname.startsWith('/app/'))) return;
      if (/\.\w{2,5}$/.test(url.pathname) || !sendAsset(req, res, 'index.html', false)) throw new Fail(404, 'There is nothing at this address.');
    } catch (e) {
      const known = e instanceof Fail;
      if (!known) console.error(e);
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(known ? e.status : 500, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ error: known ? e.message : 'Something went wrong on the server. The details are in its log.' }));
    }
  }

  const server: Server = createServer((req, res) => { void answer(req, res); });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const refuse = (line: string) => { socket.end(`HTTP/1.1 ${line}\r\nconnection: close\r\n\r\n`); };
    socket.on('error', () => socket.destroy());
    const id = /^\/live\/([a-z0-9]+)$/.exec(req.url ?? '')?.[1];
    if (!id) return refuse('404 Not Found');
    if (!req.headers.origin || !sameSite(req)) return refuse('403 Forbidden');
    const actor = identify(req);
    if (!actor || actor.scope !== 'full') return refuse('401 Unauthorized');
    try { access.page(actor, id); } catch { return refuse('404 Not Found'); }
    sockets.handleUpgrade(req, socket, head, (ws) => { try { live.join(ws, req, actor, id); } catch { ws.close(1011); } });
  });

  return {
    server, setupCode, needsSetup: empty, pages, access, live,
    async close() {
      clearInterval(pulse);
      clearInterval(reminder);
      clearTimeout(firstReminder);
      live.stop();
      for (const s of streams) s.res.end();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      db.close();
    },
  };
}
