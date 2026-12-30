import { timingSafeEqual } from 'node:crypto';
import { type People, log, sha } from './core.ts';
import { type Db, newId } from './db.ts';
import { readdress } from './accounts.ts';

// SCIM 2.0, the standard that Okta, Microsoft Entra, OneLogin, JumpCloud and others use to add, change and remove people by themselves.

type Json = Record<string, any>;
export interface Answer { status: number; body?: Json; location?: string }
const S = 'urn:ietf:params:scim:';
const USER = `${S}schemas:core:2.0:User`;
const GROUP = `${S}schemas:core:2.0:Group`;
const LIST = `${S}api:messages:2.0:ListResponse`;
class Refused extends Error { constructor(readonly status: number, detail: string, readonly type = '') { super(detail); } }

const lower = (v: unknown) => String(v ?? '').toLowerCase();
const yes = (v: unknown) => v === true || lower(v) === 'true'; // Entra sends "True" and "False" as text

export class Scim {
  constructor(private db: Db, private people: People, private signOut: (userId: string) => void, private changed: () => void) {}
  get on() { return !!this.db.setting('scimKey'); }

  allowed(authorization: string | undefined): boolean {
    const want = this.db.setting('scimKey');
    const given = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    return !!want && !!given && timingSafeEqual(Buffer.from(sha(given)), Buffer.from(want));
  }

  handle(method: string, path: string, query: URLSearchParams, body: Json, base: string): Answer {
    try {
      const [kind = '', id = '', more] = path.split('/').filter(Boolean).map(decodeURIComponent);
      if (more) throw new Refused(404, 'There is nothing at this address.');
      const url = `${base}/scim/v2`;
      if (method === 'GET' && kind === 'ServiceProviderConfig') return { status: 200, body: CONFIG(url) };
      if (method === 'GET' && kind === 'ResourceTypes') return list(TYPES(url), id);
      if (method === 'GET' && kind === 'Schemas') return list(SCHEMAS(url), id);
      if (kind === 'Users') return this.users(method, id, query, body, url);
      if (kind === 'Groups') return this.groups(method, id, query, body, url);
      throw new Refused(404, 'There is nothing at this address.');
    } catch (e) {
      if (e instanceof URIError) e = new Refused(400, 'That address does not look right.');
      if (!(e instanceof Refused)) throw e;
      return { status: e.status, body: { schemas: [`${S}api:messages:2.0:Error`], status: String(e.status), detail: e.message, ...(e.type ? { scimType: e.type } : {}) } };
    }
  }

  private page<T>(query: URLSearchParams, total: number, rows: (limit: number, offset: number) => T[]): Answer {
    const start = Math.max(1, Number(query.get('startIndex')) || 1);
    const asked = query.get('count');
    const count = asked === null ? 100 : Math.max(0, Math.min(200, Number(asked) || 0));
    const Resources = count ? rows(count, start - 1) : [];
    return { status: 200, body: { schemas: [LIST], totalResults: total, startIndex: start, itemsPerPage: Resources.length, Resources: Resources as any } };
  }
  /** The one kind of filter these systems use to look something up: attribute eq "value". */
  private filter(query: URLSearchParams, known: Record<string, string>): { sql: string; args: string[] } {
    const text = query.get('filter');
    if (!text) return { sql: '1', args: [] };
    const m = /^\s*([\w.:]+(?:\[type eq "work"\]\.value)?)\s+eq\s+("(?:[^"\\]|\\.)*"|true|false)\s*$/i.exec(text);
    const column = m && known[lower(m[1]).replace(lower(`${USER}:`), '').replace(lower(`${GROUP}:`), '')];
    if (!m || !column) throw new Refused(400, 'Only filters like userName eq "sam@example.com" are supported.', 'invalidFilter');
    const value = m[2]!.startsWith('"') ? JSON.parse(m[2]!) as string : m[2]!;
    return { sql: column, args: Array(column.split('?').length - 1).fill(value) };
  }

  // ---------- people ----------

  /** Someone who was deleted over there is only switched off here, and counts as gone. */
  private static THERE = 'erased = 0 AND (disabled = 0 OR outside_id IS NOT NULL OR outside_name IS NOT NULL)';
  private user(id: string) { const u = this.db.get<any>(`SELECT id, email, name, role, disabled, created_at, outside_id, outside_name FROM users WHERE id = ? AND ${Scim.THERE}`, id); if (!u) throw new Refused(404, 'There is no such person.'); return u; }
  private showUser(u: any, url: string): Json {
    const [first, ...rest] = u.name.split(' ');
    return {
      schemas: [USER], id: u.id, ...(u.outside_id ? { externalId: u.outside_id } : {}), userName: u.outside_name ?? u.email, displayName: u.name,
      name: { formatted: u.name, givenName: first, familyName: rest.join(' ') }, emails: [{ value: u.email, type: 'work', primary: true }], active: !u.disabled,
      groups: this.db.all<any>("SELECT g.id, g.name FROM group_members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? AND g.outside = 'scim'", u.id).map((g) => ({ value: g.id, display: g.name, $ref: `${url}/Groups/${g.id}` })),
      meta: { resourceType: 'User', created: new Date(u.created_at).toISOString(), location: `${url}/Users/${u.id}` },
    };
  }

  private users(method: string, id: string, query: URLSearchParams, body: Json, url: string): Answer {
    if (!id) {
      if (method === 'GET') {
        const f = this.filter(query, { username: '(outside_name = ? OR (outside_name IS NULL AND email = ?))', externalid: 'outside_id = ?', id: 'id = ?', 'emails.value': 'email = ?', emails: 'email = ?', 'emails[type eq "work"].value': 'email = ?' });
        const where = `${Scim.THERE} AND ${f.sql}`;
        return this.page(query, this.db.get<any>(`SELECT count(*) c FROM users WHERE ${where}`, ...f.args)!.c, (limit, offset) => this.db.all<any>(`SELECT id, email, name, role, disabled, created_at, outside_id, outside_name FROM users WHERE ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`, ...f.args, limit, offset).map((u) => this.showUser(u, url)));
      }
      if (method !== 'POST') throw new Refused(405, 'That does not work here.');
      const want = this.wanted(body);
      if (!want.email) throw new Refused(400, 'An email address is needed.', 'invalidValue');
      const made = this.db.tx(() => {
        const old = this.db.get<any>('SELECT id, disabled FROM users WHERE email = ? OR outside_name = ?', want.email!, want.userName ?? want.email!);
        if (old && !old.disabled) throw new Refused(409, 'Someone already has that name or email address.', 'uniqueness');
        const user = old ?? this.people.add(want.email!, want.name || want.email!, 'none', 'member');
        this.write(user.id, { ...want, active: want.active ?? true, name: want.name || want.email! });
        log(this.db, null, old ? 'person.returned' : 'person.joined', `${want.email} (company system)`);
        return user.id as string;
      });
      this.changed();
      return { status: 201, body: this.showUser(this.user(made), url), location: `${url}/Users/${made}` };
    }
    const u = this.user(id);
    if (method === 'GET') return { status: 200, body: this.showUser(u, url) };
    if (method === 'DELETE') { this.write(id, { active: false }); this.db.run('UPDATE users SET outside_id = NULL, outside_name = NULL WHERE id = ?', id); this.changed(); return { status: 204 }; }
    if (method === 'PUT') this.write(id, { ...this.wanted(body), active: body.active === undefined ? true : yes(body.active) });
    else if (method === 'PATCH') {
      const all: Json = {};
      for (const op of this.operations(body)) {
        if (op.op === 'remove') continue; // nothing we keep can be left empty
        const put = (path: string, value: any) => {
          const p = lower(path).replace(lower(`${USER}:`), '');
          if (/^emails(\[.*\])?(\.value)?$/.test(p)) all.emails = typeof value === 'string' ? [{ value, primary: true }] : value;
          else if (/^name\.(givenname|familyname|formatted)$/.test(p)) (all.name ??= {})[p === 'name.givenname' ? 'givenName' : p === 'name.familyname' ? 'familyName' : 'formatted'] = value;
          else if (p === 'name') all.name = { ...all.name, ...value };
          else { const k = ({ username: 'userName', displayname: 'displayName', externalid: 'externalId', active: 'active' } as Json)[p]; if (k) all[k] = value; }
        };
        if (op.path) put(op.path, op.value); else for (const [k, v] of Object.entries(op.value ?? {})) put(k, v);
      }
      // A first name that comes alone belongs with the last name we already have.
      if (all.name && !all.name.formatted) { const [first, ...rest] = u.name.split(' '); all.name = { givenName: first, familyName: rest.join(' '), ...all.name }; }
      this.write(id, this.wanted(all));
    } else throw new Refused(405, 'That does not work here.');
    this.changed();
    return { status: 200, body: this.showUser(this.user(id), url) };
  }

  private wanted(b: Json): { userName?: string; email?: string; name?: string; externalId?: string; active?: boolean } {
    const emails: Json[] = Array.isArray(b.emails) ? b.emails : [];
    const main = emails.find((e) => yes(e?.primary)) ?? emails.find((e) => lower(e?.type) === 'work') ?? emails[0];
    const text = (v: unknown, max: number) => { const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''; return t || undefined; };
    const userName = text(b.userName, 200);
    const email = [text(main?.value, 200), userName].find((x) => x && /^[^\s@]+@[^\s@]+$/.test(x));
    return {
      userName, email, externalId: text(b.externalId, 200), active: b.active === undefined ? undefined : yes(b.active),
      name: text(b.displayName, 60) ?? text(b.name?.formatted, 60) ?? text([b.name?.givenName, b.name?.familyName].filter(Boolean).join(' '), 60),
    };
  }
  private write(id: string, w: ReturnType<Scim['wanted']>) {
    this.db.tx(() => {
      const now = this.db.get<any>('SELECT id, email, name, role, disabled FROM users WHERE id = ?', id)!;
      // Links for a new password go to this address, so the key of a company system must not be able to move the owner's.
      if (w.email && now.role !== 'owner' && lower(w.email) !== lower(now.email)) {
        if (this.db.get('SELECT 1 FROM users WHERE email = ? AND id <> ?', w.email, id)) throw new Refused(409, 'Someone already has that name or email address.', 'uniqueness');
        readdress(this.db, now, w.email, null);
        now.email = w.email;
      }
      if (w.active === false && now.role === 'owner') throw new Refused(403, 'The owner of the wiki cannot be removed from outside. Hand over the wiki first.', 'mutability');
      this.db.run('UPDATE users SET name = coalesce(?, name), outside_id = coalesce(?, outside_id), outside_name = coalesce(?, outside_name), outside = 1 WHERE id = ?', w.name ?? null, w.externalId ?? null, w.userName ?? null, id);
      if (w.active === undefined || w.active === !now.disabled) return;
      this.db.run('UPDATE users SET disabled = ? WHERE id = ?', w.active ? 0 : 1, id);
      log(this.db, null, w.active ? 'person.returned' : 'person.removed', `${now.email} (company system)`);
      if (!w.active) this.db.after(() => this.signOut(id));
    });
  }

  // ---------- groups ----------

  private group(id: string) { const g = this.db.get<any>("SELECT id, name, created_at, outside_id FROM groups WHERE id = ? AND outside = 'scim'", id); if (!g) throw new Refused(404, 'There is no such group.'); return g; }
  private showGroup(g: any, url: string, query?: URLSearchParams): Json {
    const hide = /(^|,)\s*members\s*(,|$)/i.test(query?.get('excludedAttributes') ?? '');
    return {
      schemas: [GROUP], id: g.id, ...(g.outside_id ? { externalId: g.outside_id } : {}), displayName: g.name,
      ...(hide ? {} : { members: this.db.all<any>('SELECT u.id, u.name FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND u.erased = 0', g.id).map((u) => ({ value: u.id, display: u.name, $ref: `${url}/Users/${u.id}` })) }),
      meta: { resourceType: 'Group', created: new Date(g.created_at).toISOString(), location: `${url}/Groups/${g.id}` },
    };
  }
  private groups(method: string, id: string, query: URLSearchParams, body: Json, url: string): Answer {
    if (!id) {
      if (method === 'GET') {
        const f = this.filter(query, { displayname: 'name = ?', externalid: 'outside_id = ?', id: 'id = ?' });
        const where = `outside = 'scim' AND ${f.sql}`;
        return this.page(query, this.db.get<any>(`SELECT count(*) c FROM groups WHERE ${where}`, ...f.args)!.c, (limit, offset) => this.db.all<any>(`SELECT id, name, created_at, outside_id FROM groups WHERE ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`, ...f.args, limit, offset).map((g) => this.showGroup(g, url, query)));
      }
      if (method !== 'POST') throw new Refused(405, 'That does not work here.');
      const made = newId(8);
      this.db.tx(() => {
        this.db.run("INSERT INTO groups (id, name, created_at, outside, outside_id) VALUES (?, ?, ?, 'scim', ?)", made, this.freeName(body.displayName, made), Date.now(), typeof body.externalId === 'string' ? body.externalId : null);
        this.members(made, body.members, 'replace');
        log(this.db, null, 'group.created', `${body.displayName} (company system)`);
      });
      this.changed();
      return { status: 201, body: this.showGroup(this.group(made), url), location: `${url}/Groups/${made}` };
    }
    const g = this.group(id);
    if (method === 'GET') return { status: 200, body: this.showGroup(g, url, query) };
    if (method === 'DELETE') { this.db.run('DELETE FROM groups WHERE id = ?', id); log(this.db, null, 'group.deleted', `${g.name} (company system)`); this.changed(); return { status: 204 }; }
    if (method !== 'PUT' && method !== 'PATCH') throw new Refused(405, 'That does not work here.');
    this.db.tx(() => {
      const rename = (v: unknown) => { if (v !== undefined && v !== g.name) this.db.run('UPDATE groups SET name = ? WHERE id = ?', this.freeName(v, id), id); };
      if (method === 'PUT') { rename(body.displayName); if (typeof body.externalId === 'string') this.db.run('UPDATE groups SET outside_id = ? WHERE id = ?', body.externalId, id); this.members(id, body.members ?? [], 'replace'); return; }
      for (const op of this.operations(body)) {
        const path = lower(op.path).replace(lower(`${GROUP}:`), '');
        const one = /^members\[\s*value\s+eq\s+"([^"]+)"\s*\]$/i.exec(op.path ?? '');
        if (one) this.members(id, [{ value: one[1] }], op.op);
        else if (path === 'members') this.members(id, op.value, op.op);
        else if (path === 'displayname') rename(op.value);
        else if (path === 'externalid') this.db.run('UPDATE groups SET outside_id = ? WHERE id = ?', String(op.value), id);
        else if (!path && op.value && typeof op.value === 'object') { rename(op.value.displayName); if (op.value.members) this.members(id, op.value.members, op.op); }
      }
    });
    this.changed();
    return { status: 200, body: this.showGroup(this.group(id), url, query) };
  }
  private freeName(v: unknown, id: string): string {
    const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    if (!name) throw new Refused(400, 'A group needs a name.', 'invalidValue');
    // A group made here by hand may open private spaces, so nobody outside takes it over just by using its name.
    if (this.db.get('SELECT 1 FROM groups WHERE name = ? AND id <> ?', name, id)) throw new Refused(409, 'There is already a group with that name. Rename or delete it in Wikeep first.', 'uniqueness');
    return name;
  }
  private members(group: string, value: unknown, op: string) {
    const ids = (Array.isArray(value) ? value : value ? [value] : []).map((m: any) => String(m?.value ?? m));
    if (op === 'replace' || (op === 'remove' && !ids.length)) this.db.run('DELETE FROM group_members WHERE group_id = ?', group);
    for (const u of ids) {
      if (op === 'remove') this.db.run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', group, u);
      else { if (!this.db.get('SELECT 1 FROM users WHERE id = ? AND erased = 0', u)) throw new Refused(400, `There is no person with the id ${u.slice(0, 40)}.`, 'invalidValue'); this.db.run('INSERT OR IGNORE INTO group_members VALUES (?, ?)', group, u); }
    }
  }
  private operations(body: Json): { op: string; path?: string; value?: any }[] {
    const list = body.Operations ?? body.operations;
    if (!Array.isArray(list) || !list.length || list.length > 1000) throw new Refused(400, 'Send a list of operations.', 'invalidSyntax');
    return list.map((o: any) => { const op = lower(o?.op); if (!['add', 'replace', 'remove'].includes(op)) throw new Refused(400, 'An operation must be add, replace or remove.', 'invalidSyntax'); return { op, path: typeof o.path === 'string' && o.path ? o.path : undefined, value: o.value }; });
  }
}

function list(all: Json[], id: string): Answer {
  if (!id) return { status: 200, body: { schemas: [LIST], totalResults: all.length, startIndex: 1, itemsPerPage: all.length, Resources: all } };
  const one = all.find((x) => x.id === id);
  if (!one) throw new Refused(404, 'There is nothing at this address.');
  return { status: 200, body: one };
}
const CONFIG = (url: string): Json => ({
  schemas: [`${S}schemas:core:2.0:ServiceProviderConfig`], documentationUri: 'https://github.com/uniqueopensource/wikeep/blob/main/docs/sign-in.md',
  patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
  authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The key made in Wikeep, sent as "Authorization: Bearer <key>"', primary: true }], meta: { resourceType: 'ServiceProviderConfig', location: `${url}/ServiceProviderConfig` },
});
const TYPES = (url: string): Json[] => [['User', '/Users', USER], ['Group', '/Groups', GROUP]].map(([id, endpoint, schema]) => ({ schemas: [`${S}schemas:core:2.0:ResourceType`], id, name: id, endpoint, schema, schemaExtensions: [], meta: { resourceType: 'ResourceType', location: `${url}/ResourceTypes/${id}` } }));
const field = (name: string, more: Json = {}): Json => ({ name, type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...more });
const SCHEMAS = (url: string): Json[] => [
  { id: USER, name: 'User', description: 'A person', attributes: [field('userName', { required: true, uniqueness: 'server' }), field('displayName'), field('externalId', { caseExact: true }), field('active', { type: 'boolean' }), field('name', { type: 'complex', subAttributes: [field('formatted'), field('givenName'), field('familyName')] }), field('emails', { type: 'complex', multiValued: true, subAttributes: [field('value'), field('type'), field('primary', { type: 'boolean' })] }), field('groups', { type: 'complex', multiValued: true, mutability: 'readOnly', subAttributes: [field('value', { mutability: 'readOnly' }), field('display', { mutability: 'readOnly' })] })] },
  { id: GROUP, name: 'Group', description: 'A group of people', attributes: [field('displayName', { required: true, uniqueness: 'server' }), field('externalId', { caseExact: true }), field('members', { type: 'complex', multiValued: true, subAttributes: [field('value', { mutability: 'immutable' }), field('display', { mutability: 'readOnly' })] })] },
].map((s) => ({ schemas: [`${S}schemas:core:2.0:Schema`], ...s, meta: { resourceType: 'Schema', location: `${url}/Schemas/${s.id}` } }));
