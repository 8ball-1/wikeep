import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { type Db, newId } from './db.ts';

export class Fail extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export const notFound = (what = 'That page') => new Fail(404, `${what} does not exist, or you do not have access to it.`);

export type Role = 'owner' | 'admin' | 'member' | 'guest';
export interface User { id: string; email: string; name: string; role: Role; color: string; disabled: number; created_at: number }

/** Who is acting, and how they reached us. Every read and write takes one of these. */
export interface Actor {
  user: User;
  via: 'web' | 'api' | 'ai' | 'import';
  scope: 'full' | 'write' | 'suggest' | 'read';
}

// ---------- access: the only place that decides who can see or change what ----------

export type Level = 0 | 1 | 2 | 3; // none, view, edit, manage
const LEVEL: Record<string, Level> = { view: 1, edit: 2, manage: 3 };

export class Access {
  constructor(private db: Db) {}
  private static SQL = `SELECT s.id, s.private, s.team_role, m.role,
    (SELECT max(CASE g.role WHEN 'manage' THEN 3 WHEN 'edit' THEN 2 ELSE 1 END) FROM space_groups g JOIN group_members gm ON gm.group_id = g.group_id WHERE g.space_id = s.id AND gm.user_id = ?) via_group
    FROM spaces s LEFT JOIN space_members m ON m.space_id = s.id AND m.user_id = ?`;

  private levelFrom(user: User, space: { private: number; team_role: string; role: string | null; via_group: number | null }): Level {
    if (user.disabled) return 0;
    const own = Math.max(space.role ? LEVEL[space.role]! : 0, space.via_group ?? 0) as Level;
    if (space.private || user.role === 'guest') return user.role === 'guest' ? (Math.min(own, 2) as Level) : own;
    const team = user.role === 'member' ? LEVEL[space.team_role] : 3;
    return Math.max(own, team) as Level;
  }

  space(user: User, spaceId: string): Level {
    const s = this.db.get<any>(
      `${Access.SQL} WHERE s.id = ?`, user.id, user.id, spaceId);
    return s ? this.levelFrom(user, s) : 0;
  }

  /** Every space this person can open right now, with their level. Read fresh each time and never copied elsewhere. */
  spaces(user: User): Map<string, Level> {
    const out = new Map<string, Level>();
    for (const s of this.db.all<any>(Access.SQL, user.id, user.id)) {
      const level = this.levelFrom(user, s);
      if (level) out.set(s.id, level);
    }
    return out;
  }

  /** Loads a page if the actor has at least `need`. Missing and forbidden look the same from outside. */
  page(actor: Actor, id: string, need: Level = 1, allowTrashed = false): any {
    const page = this.db.get<any>('SELECT n, id, space_id, parent_id, position, title, icon, body, is_template, created_by, updated_by, updated_via, created_at, updated_at, owner_id, review_days, checked_at, trashed_at, trash_root FROM pages WHERE id = ?', id);
    if (!page || (page.trashed_at && !allowTrashed)) throw notFound();
    this.needSpace(actor, page.space_id, need, 'That page');
    return page;
  }

  needSpace(actor: Actor, spaceId: string, need: Level, what = 'That space'): Level {
    const level = this.space(actor.user, spaceId);
    if (!level) throw notFound(what);
    if (level < need) throw new Fail(403, need === 3 ? 'Only people who manage this space can do that.' : 'You can read this space but not edit it.');
    if (need >= 2 && (actor.scope === 'read' || actor.scope === 'suggest')) throw new Fail(403, 'This access key cannot change pages directly.');
    if (need === 3 && actor.scope !== 'full') throw new Fail(403, 'Access keys cannot manage spaces. Sign in to do that.');
    return level;
  }

  admin(actor: Actor) {
    if (actor.scope !== 'full' || (actor.user.role !== 'owner' && actor.user.role !== 'admin')) throw new Fail(403, 'Only admins can do that.');
  }
}

// ---------- secrets ----------

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64')}$${(await scryptAsync(password.normalize('NFKC'), salt, 32, COST)).toString('base64')}`;
}
export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  return timingSafeEqual(await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), 32, COST), Buffer.from(hash, 'base64'));
}
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const secret = (prefix = '') => prefix + randomBytes(24).toString('base64url');

export function goodPassword(p: unknown): string {
  if (typeof p !== 'string' || p.length < 10) throw new Fail(400, 'Use a password with at least 10 characters.');
  if (p.length > 200) throw new Fail(400, 'Use a password with at most 200 characters.');
  return p;
}
export function goodText(v: unknown, what: string, max: number, min = 1): string {
  if (typeof v !== 'string') throw new Fail(400, `${what} is missing.`);
  const t = v.trim();
  if (t.length < min) throw new Fail(400, `${what} cannot be empty.`);
  if (t.length > max) throw new Fail(400, `${what} can have at most ${max} characters.`);
  return t;
}
export function goodEmail(v: unknown): string {
  const t = goodText(v, 'Email', 200);
  if (!/^[^\s@]+@[^\s@]+$/.test(t)) throw new Fail(400, 'That email address does not look right.');
  return t;
}

const COLORS = ['#2f6b4b', '#8a4b0c', '#336789', '#7a3f6b', '#5b4a8c', '#5f6414', '#1c4563', '#96372f'];

// ---------- people and sign-in ----------

const DAY = 86_400_000;
export const SESSION_DAYS = 30;

export class People {
  constructor(private db: Db) {}

  add(email: string, name: string, password: string, role: Role): User {
    if (this.db.get('SELECT 1 FROM users WHERE email = ?', email)) throw new Fail(409, 'Someone already uses that email address. Sign in instead.');
    const count = this.db.get<{ c: number }>('SELECT count(*) c FROM users')!.c;
    const id = newId(8);
    this.db.run('INSERT INTO users (id, email, name, password, role, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, email, name, password, role, COLORS[count % COLORS.length]!, Date.now());
    return this.byId(id)!;
  }
  byId(id: string): User | undefined {
    return this.db.get<User>('SELECT id, email, name, role, color, disabled, created_at FROM users WHERE id = ?', id);
  }
  startSession(userId: string): string {
    const token = secret();
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    this.db.run('INSERT INTO sessions VALUES (?, ?, ?)', sha(token), userId, Date.now() + SESSION_DAYS * DAY);
    return token;
  }
  fromSession(token: string): User | undefined {
    const s = this.db.get<{ user_id: string }>('SELECT user_id FROM sessions WHERE hash = ? AND expires_at > ?', sha(token), Date.now());
    const user = s && this.byId(s.user_id);
    return user && !user.disabled ? user : undefined;
  }
  fromKey(key: string): { user: User; scope: Actor['scope']; id: string; name: string } | undefined {
    const t = this.db.get<any>('SELECT id, user_id, scope, name, used_at FROM tokens WHERE hash = ?', sha(key));
    const user = t && this.byId(t.user_id);
    if (!user || user.disabled) return undefined;
    if (!t.used_at || Date.now() - t.used_at > 60_000) this.db.run('UPDATE tokens SET used_at = ? WHERE id = ?', Date.now(), t.id);
    return { user, scope: t.scope, id: t.id, name: t.name };
  }
}

export function log(db: Db, actor: { user: { id: string } } | null, action: string, detail = '', ip = '') {
  db.run('INSERT INTO activity (at, user_id, action, detail, ip) VALUES (?, ?, ?, ?, ?)', Date.now(), actor?.user.id ?? null, action, detail.slice(0, 500), ip);
}
