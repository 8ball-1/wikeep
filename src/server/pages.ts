import { applyPatch, createTwoFilesPatch, parsePatch } from 'diff';
import { type Access, type Actor, Fail, type User, goodText, log, notFound } from './core.ts';
import { type Db, marks, newId } from './db.ts';
import { type Live, MAX_BODY } from './live.ts';
import { type Hit, freshness, pageLinks, ranges, snippet } from '../shared/text.ts';

export type Event =
  | { type: 'tree'; space: string }
  | { type: 'page'; space: string; page: string }
  | { type: 'presence'; space: string; page: string }
  | { type: 'comments'; space: string; page: string }
  | { type: 'suggestions'; space: string }
  | { type: 'spaces' }
  | { type: 'notices'; user: string };

const SESSION = 10 * 60_000; // edits by one person within this window are one history entry
const PERSON = (alias: string, col: string) => `(SELECT json_object('id', u.id, 'name', u.name, 'color', u.color) FROM users u WHERE u.id = ${alias}.${col})`;
const person = (json: string | null) => (json ? JSON.parse(json) as { id: string; name: string; color: string } : null);

export class Pages {
  emit: (e: Event) => void = () => {};
  /** Told about things that other services may want to hear of. */
  happened: (event: 'created' | 'changed' | 'comment' | 'suggestion' | 'due', page: string, who: string, via: string, text?: string) => void = () => {};
  private name(id: string | null) { return (id && this.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', id)?.name) || 'Someone'; }

  constructor(private db: Db, private access: Access, private live: Live) {
    live.onSaved = (id, body, by, opts) => this.saved(id, body, by, opts);
    live.onPresence = (id) => {
      const p = db.get<{ space_id: string }>('SELECT space_id FROM pages WHERE id = ?', id);
      if (p) this.emit({ type: 'presence', space: p.space_id, page: id });
    };
  }

  // ---------- reading ----------

  tree(actor: Actor, spaceId: string) {
    this.access.needSpace(actor, spaceId, 1);
    const now = Date.now();
    return this.db.all<any>('SELECT id, parent_id, title, icon, review_days, checked_at, created_at, is_template FROM pages WHERE space_id = ? AND trashed_at IS NULL ORDER BY position, n', spaceId)
      .map((p) => ({ id: p.id, parent: p.parent_id, title: p.title, icon: p.icon, fresh: freshness(p, now).state, template: !!p.is_template }));
  }

  /** The chain of pages above this one, nearest last. */
  above(page: { parent_id: string | null }): { id: string; title: string; icon: string }[] {
    if (!page.parent_id) return [];
    return this.db.all<any>(`WITH RECURSIVE up(id, parent_id, title, icon, d) AS (
      SELECT id, parent_id, title, icon, 0 FROM pages WHERE id = ? UNION ALL
      SELECT p.id, p.parent_id, p.title, p.icon, d + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE d < 100)
      SELECT id, title, icon FROM up ORDER BY d DESC`, page.parent_id);
  }

  read(actor: Actor, id: string) {
    const p = this.access.page(actor, id, 1, true);
    const level = this.access.space(actor.user, p.space_id);
    const space = this.db.get<any>('SELECT id, name, icon FROM spaces WHERE id = ?', p.space_id);
    const who = this.db.get<any>(`SELECT ${PERSON('p', 'created_by')} a, ${PERSON('p', 'updated_by')} b, ${PERSON('p', 'owner_id')} c FROM pages p WHERE p.id = ?`, id)!;
    return {
      id: p.id, title: p.title, icon: p.icon, body: this.live.text(id), space, parent: p.parent_id, above: this.above(p),
      template: !!p.is_template, canEdit: level >= 2, canManage: level >= 3, trashedAt: p.trashed_at,
      createdAt: p.created_at, createdBy: person(who.a), updatedAt: p.updated_at, updatedBy: person(who.b), updatedVia: p.updated_via,
      owner: person(who.c), reviewDays: p.review_days, checkedAt: p.checked_at, fresh: freshness(p),
      stamps: this.db.all<any>(`SELECT s.at, ${PERSON('s', 'user_id')} who FROM stamps s WHERE page_id = ? ORDER BY id DESC LIMIT 6`, id).map((s) => ({ at: s.at, who: person(s.who) })),
      tags: this.db.all<{ tag: string }>('SELECT tag FROM tags WHERE page_id = ? ORDER BY tag', id).map((t) => t.tag),
      starred: !!this.db.get('SELECT 1 FROM stars WHERE user_id = ? AND page_id = ?', actor.user.id, id),
      following: !!this.db.get('SELECT 1 FROM follows WHERE user_id = ? AND page_id = ?', actor.user.id, id),
      seenBy: this.db.get<{ c: number }>('SELECT count(*) c FROM visits WHERE page_id = ?', id)!.c,
      files: this.db.all<any>('SELECT id, name, size, created_at at FROM files WHERE page_id = ? ORDER BY created_at DESC LIMIT 200', id),
      linkedFrom: this.linkedFrom(actor, p), links: this.wikiLinks(actor, p),
      editing: this.live.editors(id),
      openComments: this.db.get<{ c: number }>('SELECT count(*) c FROM comments WHERE page_id = ? AND thread_id IS NULL AND resolved = 0', id)!.c,
      openSuggestions: this.db.get<{ c: number }>("SELECT count(*) c FROM suggestions WHERE page_id = ? AND status = 'open'", id)!.c,
    };
  }
  visited(actor: Actor, id: string) {
    this.db.run('INSERT INTO visits VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at', actor.user.id, id, Date.now());
  }

  private linkedFrom(actor: Actor, page: any) {
    const spaces = [...this.access.spaces(actor.user).keys()];
    if (!spaces.length) return [];
    return this.db.all<any>(`SELECT DISTINCT p.id, p.title, p.icon FROM links l JOIN pages p ON p.id = l.from_id
      WHERE (l.to_id = ? OR (l.to_id IS NULL AND l.to_title = ? COLLATE NOCASE)) AND p.id <> ? AND p.trashed_at IS NULL AND p.space_id IN (${marks(spaces.length)}) ORDER BY p.title LIMIT 50`,
    page.id, page.title, page.id, ...spaces);
  }

  /** Where each [[Page title]] in this page leads, for this reader. */
  private wikiLinks(actor: Actor, page: any): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const l of pageLinks(this.live.text(page.id))) if (l.title) out[l.title.toLowerCase()] = this.byTitle(actor, l.title, page.space_id)?.id ?? null;
    return out;
  }

  byTitle(actor: Actor, title: string, preferSpace = ''): { id: string; title: string } | undefined {
    const spaces = [...this.access.spaces(actor.user).keys()];
    if (!spaces.length) return undefined;
    return this.db.get<any>(`SELECT id, title FROM pages WHERE title = ? COLLATE NOCASE AND trashed_at IS NULL AND space_id IN (${marks(spaces.length)}) ORDER BY space_id = ? DESC, n LIMIT 1`, title, ...spaces, preferSpace);
  }

  search(actor: Actor, q: string, opts: { space?: string; tag?: string; limit?: number } = {}) {
    const allowed = [...this.access.spaces(actor.user).keys()].filter((s) => !opts.space || s === opts.space);
    const limit = Math.min(opts.limit ?? 20, 50);
    const text = q.normalize('NFC').trim().slice(0, 200);
    const words = [...new Set(text.split(/\s+/).filter(Boolean))].slice(0, 12);
    if (!allowed.length || (!words.length && !opts.tag)) return [];

    const where = [`p.space_id IN (${marks(allowed.length)})`, 'p.trashed_at IS NULL'];
    const args: (string | number)[] = [...allowed];
    if (opts.tag) { where.push('p.id IN (SELECT page_id FROM tags WHERE tag = ?)'); args.push(opts.tag); }
    // The index holds pieces of three characters, so it works in any language. Shorter words fall back to a plain scan.
    const long = words.filter((w) => [...w].length >= 3);
    for (const w of words) if (!long.includes(w)) { where.push("(p.title LIKE ? ESCAPE '\\' OR p.body LIKE ? ESCAPE '\\')"); const like = `%${w.replace(/[\\%_]/g, '\\$&')}%`; args.push(like, like); }
    const quote = (w: string) => `"${w.replace(/"/g, '""')}"`;
    const fields = 'p.id, p.title, p.icon, p.body, p.space_id, p.parent_id, p.updated_at, s.name space_name, s.icon space_icon';
    const order = 'p.title = ? COLLATE NOCASE DESC, instr(lower(p.title), lower(?)) = 1 DESC, instr(lower(p.title), lower(?)) > 0 DESC';

    let rows: any[];
    if (long.length) {
      const sql = `SELECT ${fields} FROM pages_fts f JOIN pages p ON p.n = f.rowid JOIN spaces s ON s.id = p.space_id WHERE pages_fts MATCH ? AND ${where.join(' AND ')}`;
      rows = this.db.all(`${sql} ORDER BY ${order}, bm25(pages_fts, 8.0, 1.0) LIMIT ${limit}`, long.map(quote).join(' AND '), ...args, text, text, text);
      const letters = [...text.toLowerCase().replace(/\s+/g, ' ')];
      if (!rows.length && letters.length >= 5) {
        // Nothing matched exactly. Look for titles that share most of their three-letter pieces, which forgives typing mistakes.
        const pieces = [...new Set(letters.slice(0, -2).map((_, i) => letters.slice(i, i + 3).join('')))];
        rows = this.db.all<any>(`${sql} ORDER BY bm25(pages_fts, 8.0, 0.0) LIMIT 40`, `title : (${pieces.map(quote).join(' OR ')})`, ...args)
          .filter((r) => pieces.filter((t) => r.title.toLowerCase().includes(t)).length >= Math.max(2, pieces.length * 0.4)).slice(0, 8);
      }
    } else {
      rows = this.db.all(`SELECT ${fields} FROM pages p JOIN spaces s ON s.id = p.space_id WHERE ${where.join(' AND ')} ORDER BY ${words.length ? `${order}, ` : ''}p.updated_at DESC LIMIT ${limit}`, ...args, ...(words.length ? [text, text, text] : []));
    }
    if (text.length >= 3 && !opts.tag && rows.length < limit) {
      // Pages that hold a file with this name, such as "budget.xlsx".
      const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
      const seen = new Set(rows.map((r) => r.id));
      rows.push(...this.db.all<any>(`SELECT ${fields}, f.name file FROM files f JOIN pages p ON p.id = f.page_id JOIN spaces s ON s.id = p.space_id WHERE f.name LIKE ? ESCAPE '\\' AND p.space_id IN (${marks(allowed.length)}) AND p.trashed_at IS NULL GROUP BY p.id LIMIT ${limit - rows.length}`, like, ...allowed).filter((r) => !seen.has(r.id)));
    }
    return rows.map((r) => ({
      file: (r.file ?? '') as string,
      id: r.id as string, title: r.title as string, icon: r.icon as string, space: { id: r.space_id, name: r.space_name, icon: r.space_icon },
      above: this.above(r).map((a) => a.title), updatedAt: r.updated_at as number,
      titleMarks: ranges(r.title, words), hit: snippet(r.body, words) as Hit,
    }));
  }

  /** Pages that bear on a question, best first, with the parts that matter. Any word may match, unlike in search. */
  related(actor: Actor, question: string, limit: number) {
    const allowed = [...this.access.spaces(actor.user).keys()];
    const pieces = new Set<string>();
    for (const token of question.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []) {
      const w = token.toLowerCase();
      const letters = [...w];
      if (/^[A-Z]{2}$/.test(token)) pieces.add(w);
      else if (/^[a-z0-9]+$/.test(w)) {
        if (letters.length >= 3 && !COMMON.has(w)) pieces.add(w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w);
      } else for (let i = 0; i + 3 <= letters.length; i++) pieces.add(letters.slice(i, i + 3).join(''));
    }
    if (!allowed.length || !pieces.size) return [];
    const words = [...pieces].slice(0, 60);
    const long = words.filter((w) => w.length >= 3);
    const short = words.filter((w) => w.length === 2);
    const fields = 'p.id, p.title, p.icon, p.body, p.review_days, p.checked_at, p.created_at, s.name space';
    const visible = `p.trashed_at IS NULL AND p.is_template = 0 AND p.space_id IN (${marks(allowed.length)})`;
    const rows = long.length ? this.db.all<any>(`SELECT ${fields} FROM pages_fts f JOIN pages p ON p.n = f.rowid JOIN spaces s ON s.id = p.space_id
      WHERE pages_fts MATCH ? AND ${visible} ORDER BY bm25(pages_fts, 6.0, 1.0) LIMIT ${limit}`, long.map((w) => `"${w}"`).join(' OR '), ...allowed) : [];
    // A two-letter acronym is too short for the trigram index. Match it as a whole word.
    if (short.length && rows.length < limit) {
      const matches = short.map(() => "(' ' || (p.title || ' ' || p.body) || ' ') GLOB ?").join(' OR ');
      const extra = this.db.all<any>(`SELECT ${fields} FROM pages p JOIN spaces s ON s.id = p.space_id
        WHERE ${visible} AND (${matches}) LIMIT ${limit}`, ...allowed, ...short.map((w) => `*[^A-Za-z0-9]${w.toUpperCase()}[^A-Za-z0-9]*`));
      const seen = new Set(rows.map((r) => r.id));
      rows.push(...extra.filter((r) => !seen.has(r.id)).slice(0, limit - rows.length));
    }
    return rows.map((r) => ({ id: r.id as string, title: r.title as string, icon: r.icon as string, space: r.space as string, due: freshness(r).state === 'due', text: excerpt(r.body, words, 3500) }));
  }

  /** A page and everything under it, in reading order, for printing and presenting. */
  branch(actor: Actor, id: string, below: boolean) {
    const top = this.access.page(actor, id);
    const out: { id: string; title: string; icon: string; depth: number; body: string; links: Record<string, string | null> }[] = [];
    const walk = (p: any, depth: number) => {
      if (out.length >= 500) return;
      out.push({ id: p.id, title: p.title, icon: p.icon, depth, body: this.live.text(p.id), links: this.wikiLinks(actor, p) });
      if (below) for (const c of this.db.all<any>('SELECT id, title, icon, space_id FROM pages WHERE parent_id = ? AND trashed_at IS NULL ORDER BY position, n', p.id)) walk(c, depth + 1);
    };
    walk(top, 0);
    return { space: this.db.get<any>('SELECT name FROM spaces WHERE id = ?', top.space_id)!.name, updatedAt: top.updated_at, pages: out };
  }

  /** Every page in a space and the links between them. */
  map(actor: Actor, spaceId: string) {
    this.access.needSpace(actor, spaceId, 1);
    const pages = this.db.all<any>('SELECT id, title, icon, parent_id parent FROM pages WHERE space_id = ? AND trashed_at IS NULL ORDER BY n LIMIT 1500', spaceId);
    const links = this.db.all<any>(`SELECT DISTINCT l.from_id a, coalesce(l.to_id, t.id) b FROM links l JOIN pages p ON p.id = l.from_id LEFT JOIN pages t ON l.to_id IS NULL AND t.title = l.to_title COLLATE NOCASE AND t.space_id = p.space_id AND t.trashed_at IS NULL
      WHERE p.space_id = ? AND p.trashed_at IS NULL`, spaceId).filter((l) => l.b);
    const here = new Set(pages.map((p) => p.id));
    return { pages, links: links.filter((l) => here.has(l.b) && l.a !== l.b) };
  }

  /** What one person has been working on, limited to pages the reader may open. */
  person(actor: Actor, userId: string) {
    const them = this.db.get<any>('SELECT id, name, color, role, created_at at FROM users WHERE id = ?', userId);
    if (!them) throw notFound('That person');
    const spaces = [...this.access.spaces(actor.user).keys()];
    if (actor.user.role === 'guest' && userId !== actor.user.id && !spaces.some((s) => this.canSee(userId, s))) throw notFound('That person');
    const pages = !spaces.length ? [] : this.db.all<any>(`SELECT p.id, p.title, p.icon, s.name space, max(r.saved_at) at FROM revisions r JOIN pages p ON p.id = r.page_id JOIN spaces s ON s.id = p.space_id WHERE r.user_id = ? AND p.trashed_at IS NULL AND p.space_id IN (${marks(spaces.length)}) GROUP BY p.id ORDER BY at DESC LIMIT 20`, userId, ...spaces);
    const days = !spaces.length ? [] : this.db.all<any>(`SELECT r.saved_at / 86400000 day, count(*) c FROM revisions r JOIN pages p ON p.id = r.page_id WHERE r.user_id = ? AND r.saved_at > ? AND p.space_id IN (${marks(spaces.length)}) GROUP BY day`, userId, Date.now() - 366 * 86_400_000, ...spaces);
    return { ...them, pages, days, looksAfter: this.list(actor, 'p.trashed_at IS NULL AND p.owner_id = ?', [userId], 'p.title', 50) };
  }

  recent(actor: Actor, limit = 12) {
    return this.list(actor, 'p.trashed_at IS NULL', [], 'p.updated_at DESC', limit);
  }
  private list(actor: Actor, where: string, args: any[], order: string, limit: number, join = '') {
    const spaces = [...this.access.spaces(actor.user).keys()];
    if (!spaces.length) return [];
    return this.db.all<any>(`SELECT p.id, p.title, p.icon, p.updated_at, p.updated_via, p.review_days, p.checked_at, p.created_at, p.trashed_at, s.name space_name, ${PERSON('p', 'updated_by')} who, ${PERSON('p', 'owner_id')} own
      FROM pages p JOIN spaces s ON s.id = p.space_id ${join} WHERE ${where} AND p.space_id IN (${marks(spaces.length)}) ORDER BY ${order} LIMIT ${limit}`, ...args, ...spaces)
      .map((p) => ({ id: p.id, title: p.title, icon: p.icon, space: p.space_name, updatedAt: p.updated_at, updatedVia: p.updated_via, updatedBy: person(p.who), owner: person(p.own), fresh: freshness(p), trashedAt: p.trashed_at }));
  }
  home(actor: Actor) {
    return {
      recent: this.recent(actor),
      visited: this.list(actor, 'p.trashed_at IS NULL AND v.user_id = ?', [actor.user.id], 'v.at DESC', 6, 'JOIN visits v ON v.page_id = p.id'),
      starred: this.list(actor, 'p.trashed_at IS NULL AND st.user_id = ?', [actor.user.id], 'p.title', 30, 'JOIN stars st ON st.page_id = p.id'),
    };
  }

  /** Pages that need someone's attention: overdue for a check, or with links that go nowhere. */
  care(actor: Actor) {
    const now = Date.now();
    const due = this.list(actor, 'p.trashed_at IS NULL AND p.review_days IS NOT NULL AND coalesce(p.checked_at, p.created_at) + p.review_days * 86400000 < ?', [now + 7 * 86_400_000], 'coalesce(p.checked_at, p.created_at) + p.review_days * 86400000', 100)
      .filter((p) => p.fresh.state !== 'ok');
    const spaces = [...this.access.spaces(actor.user).keys()];
    const mine = marks(spaces.length);
    const broken = !spaces.length ? [] : this.db.all<any>(`SELECT p.id, p.title, p.icon, s.name space, group_concat(coalesce(l.to_title, CASE WHEN t.space_id IN (${mine}) THEN t.title END, 'a deleted page'), char(10)) missing
      FROM links l JOIN pages p ON p.id = l.from_id JOIN spaces s ON s.id = p.space_id LEFT JOIN pages t ON t.id = l.to_id
      WHERE p.trashed_at IS NULL AND p.space_id IN (${mine})
        AND ((l.to_id IS NOT NULL AND (t.id IS NULL OR t.trashed_at IS NOT NULL))
          OR (l.to_id IS NULL AND NOT EXISTS (SELECT 1 FROM pages x WHERE x.title = l.to_title COLLATE NOCASE AND x.trashed_at IS NULL AND x.space_id IN (${mine}))))
      GROUP BY p.id ORDER BY p.title LIMIT 100`, ...spaces, ...spaces, ...spaces).map((b) => ({ ...b, missing: b.missing.split('\n') }));
    return { due, broken, suggestions: this.suggestions(actor) };
  }

  // ---------- writing ----------

  create(actor: Actor, input: { space: string; parent?: string | null; title?: unknown; body?: string; icon?: string; from?: string; template?: boolean }): string {
    this.access.needSpace(actor, input.space, 2);
    const parent = input.parent || null;
    if (parent && this.access.page(actor, parent, 2).space_id !== input.space) throw new Fail(400, 'The parent page is in a different space.');
    let { body = '', icon = '' } = input;
    if (input.from) { const t = this.access.page(actor, input.from); body = this.live.text(t.id); icon ||= t.icon; }
    if (body.length > MAX_BODY) throw new Fail(413, 'That page is too long. Split it into smaller pages.');
    const title = cleanTitle(input.title ?? '');
    const id = newId();
    const now = Date.now();
    body = body.replace(/\r\n?/g, '\n');
    this.db.tx(() => {
      const last = this.db.get<{ m: number | null }>('SELECT max(position) m FROM pages WHERE space_id = ? AND parent_id IS ? AND trashed_at IS NULL', input.space, parent)!.m ?? 0;
      this.db.run(`INSERT INTO pages (id, space_id, parent_id, position, title, icon, body, is_template, created_by, updated_by, updated_via, created_at, updated_at) VALUES (${marks(13)})`,
        id, input.space, parent, last + 1024, title, icon.slice(0, 16), body, input.template ? 1 : 0, actor.user.id, actor.user.id, actor.via, now, now);
      this.db.run('INSERT INTO revisions (page_id, title, body, user_id, via, started_at, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, title, body, actor.user.id, actor.via, now, now);
      this.index(id, body);
    });
    this.emit({ type: 'tree', space: input.space });
    this.happened('created', id, actor.user.name, actor.via);
    return id;
  }

  private index(id: string, body: string) {
    this.db.run('DELETE FROM links WHERE from_id = ?', id);
    for (const l of pageLinks(body)) this.db.run('INSERT INTO links VALUES (?, ?, ?)', id, l.id ?? null, l.title ?? null);
  }

  private saved(id: string, body: string, by: { userId: string; via: Actor['via'] }, opts: { newRevision: boolean; note: string }) {
    const now = Date.now();
    const page = this.db.get<{ title: string; space_id: string }>('SELECT title, space_id FROM pages WHERE id = ?', id)!;
    this.db.run('UPDATE pages SET body = ?, updated_at = ?, updated_by = ?, updated_via = ? WHERE id = ?', body, now, by.userId, by.via, id);
    this.index(id, body);
    const fresh = this.remember(id, page.title, body, by, opts, now);
    this.emit({ type: 'page', space: page.space_id, page: id });
    this.happened('changed', id, this.name(by.userId), by.via);
    if (fresh) for (const f of this.db.all<{ user_id: string }>('SELECT user_id FROM follows WHERE page_id = ? AND user_id <> ?', id, by.userId)) {
      const waiting = this.db.get("SELECT 1 FROM notices WHERE user_id = ? AND page_id = ? AND kind = 'changed' AND read = 0", f.user_id, id);
      if (!waiting && this.canSee(f.user_id, page.space_id)) this.tell(f.user_id, 'changed', id, by.userId);
    }
  }

  private remember(id: string, title: string, body: string, by: { userId: string; via: string }, opts: { newRevision: boolean; note: string }, now: number): boolean {
    const last = this.db.get<any>('SELECT id, user_id, via, note, saved_at, started_at FROM revisions WHERE page_id = ? ORDER BY id DESC LIMIT 1', id);
    if (last && !opts.newRevision && !last.note && last.user_id === by.userId && last.via === by.via && now - last.saved_at < SESSION && now - last.started_at < 6 * SESSION) {
      this.db.run('UPDATE revisions SET title = ?, body = ?, saved_at = ? WHERE id = ?', title, body, now, last.id);
      return false;
    } else {
      this.db.run('INSERT INTO revisions (page_id, title, body, user_id, via, note, started_at, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, title, body, by.userId, by.via, opts.note, now, now);
      return true;
    }
  }

  write(actor: Actor, id: string, make: (now: string) => string, note = ''): string {
    this.access.page(actor, id, 2);
    return this.live.change(id, actor, make, note);
  }

  details(actor: Actor, id: string, input: any) {
    const p = this.access.page(actor, id, 2);
    this.db.tx(() => {
      if (input.title !== undefined) {
        const title = cleanTitle(input.title);
        if (title !== p.title) {
          const now = Date.now();
          this.db.run('UPDATE pages SET title = ?, updated_at = ?, updated_by = ?, updated_via = ? WHERE id = ?', title, now, actor.user.id, actor.via, id);
          this.remember(id, title, this.live.text(id), { userId: actor.user.id, via: actor.via }, { newRevision: false, note: '' }, now);
        }
      }
      if (input.icon !== undefined) this.db.run('UPDATE pages SET icon = ? WHERE id = ?', String(input.icon ?? '').slice(0, 16), id);
      if (input.template !== undefined) this.db.run('UPDATE pages SET is_template = ? WHERE id = ?', input.template ? 1 : 0, id);
      if (input.owner !== undefined) {
        if (input.owner !== null && !this.canSee(input.owner, p.space_id)) throw new Fail(400, 'That person cannot open this space, so they cannot look after this page.');
        this.db.run('UPDATE pages SET owner_id = ? WHERE id = ?', input.owner, id);
      }
      if (input.reviewDays !== undefined) {
        const days = input.reviewDays === null ? null : Number(input.reviewDays);
        if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new Fail(400, 'Choose between 1 and 3650 days.');
        this.db.run('UPDATE pages SET review_days = ?, reminded_at = NULL, checked_at = coalesce(checked_at, CASE WHEN ? IS NULL THEN NULL ELSE ? END) WHERE id = ?', days, days, Date.now(), id);
      }
      if (input.tags !== undefined) {
        if (!Array.isArray(input.tags) || input.tags.length > 30) throw new Fail(400, 'A page can have at most 30 tags.');
        this.db.run('DELETE FROM tags WHERE page_id = ?', id);
        for (const t of input.tags) { const tag = goodText(t, 'Tag', 40).replace(/^#+/, ''); if (tag) this.db.run('INSERT OR IGNORE INTO tags VALUES (?, ?)', id, tag); }
      }
    });
    this.emit({ type: 'tree', space: p.space_id });
    this.emit({ type: 'page', space: p.space_id, page: id });
  }

  canSee(userId: string, spaceId: string): boolean {
    const u = this.db.get<User>('SELECT id, email, name, role, color, disabled, created_at FROM users WHERE id = ?', userId);
    return !!u && this.access.space(u, spaceId) > 0;
  }

  /** Marks the page as read through and still correct today. */
  stamp(actor: Actor, id: string) {
    const p = this.access.page(actor, id, 2);
    if (actor.scope !== 'full') throw new Fail(403, 'Only a person can mark a page as checked.');
    this.db.tx(() => {
      this.db.run('INSERT INTO stamps (page_id, user_id, at) VALUES (?, ?, ?)', id, actor.user.id, Date.now());
      this.db.run('UPDATE pages SET checked_at = ?, reminded_at = NULL WHERE id = ?', Date.now(), id);
    });
    this.emit({ type: 'tree', space: p.space_id });
    this.emit({ type: 'page', space: p.space_id, page: id });
  }

  private below(id: string): string[] {
    return this.db.all<{ id: string }>('WITH RECURSIVE d(id) AS (SELECT ? UNION SELECT p.id FROM pages p JOIN d ON p.parent_id = d.id) SELECT id FROM d', id).map((r) => r.id);
  }

  /** Moving a page changes one row, however many pages sit under it. Only a move to another space touches the rest. */
  move(actor: Actor, id: string, to: { space?: string; parent?: string | null; before?: string | null }) {
    const p = this.access.page(actor, id, 2);
    const space = to.space ?? p.space_id;
    if (space !== p.space_id) this.access.needSpace(actor, space, 2);
    const parent = to.parent ?? null;
    if (parent && this.access.page(actor, parent, 2).space_id !== space) throw new Fail(400, 'The parent page is in a different space.');
    this.db.tx(() => {
      const family = this.below(id);
      if (parent && family.includes(parent)) throw new Fail(400, 'A page cannot be moved inside itself.');
      const siblings = this.db.all<{ id: string; position: number }>('SELECT id, position FROM pages WHERE space_id = ? AND parent_id IS ? AND trashed_at IS NULL AND id <> ? ORDER BY position, n', space, parent, id);
      let at = to.before ? siblings.findIndex((s) => s.id === to.before) : siblings.length;
      if (at < 0) at = siblings.length;
      const lo = siblings[at - 1]?.position ?? (siblings[at] ? siblings[at]!.position - 2048 : 0);
      const hi = siblings[at]?.position ?? lo + 2048;
      let position = (lo + hi) / 2;
      if (hi - lo < 1e-6) {
        siblings.splice(at, 0, { id, position: 0 });
        siblings.forEach((s, i) => this.db.run('UPDATE pages SET position = ? WHERE id = ?', (i + 1) * 1024, s.id));
        position = (at + 1) * 1024;
      }
      this.db.run('UPDATE pages SET parent_id = ?, position = ? WHERE id = ?', parent, position, id);
      if (space !== p.space_id) {
        for (const child of family) this.db.run('UPDATE pages SET space_id = ? WHERE id = ?', space, child);
        this.db.run(`UPDATE suggestions SET space_id = ? WHERE page_id IN (${marks(family.length)})`, space, ...family);
      }
    });
    this.emit({ type: 'tree', space: p.space_id });
    if (space !== p.space_id) { this.emit({ type: 'tree', space }); this.emit({ type: 'spaces' }); }
  }

  trash(actor: Actor, id: string) {
    const p = this.access.page(actor, id, 2);
    this.db.tx(() => {
      const now = Date.now();
      for (const child of this.below(id)) this.db.run('UPDATE pages SET trashed_at = ?, trash_root = ? WHERE id = ? AND trashed_at IS NULL', now, id, child);
    });
    this.emit({ type: 'tree', space: p.space_id });
    this.emit({ type: 'spaces' });
  }
  trashed(actor: Actor, spaceId: string) {
    this.access.needSpace(actor, spaceId, 2);
    return this.db.all<any>(`SELECT p.id, p.title, p.icon, p.trashed_at at, (SELECT count(*) - 1 FROM pages c WHERE c.trash_root = p.id) inside FROM pages p WHERE space_id = ? AND trash_root = p.id ORDER BY trashed_at DESC`, spaceId);
  }
  restore(actor: Actor, id: string) {
    const p = this.access.page(actor, id, 2, true);
    if (!p.trashed_at) return;
    this.db.tx(() => {
      const parentOk = p.parent_id && this.db.get('SELECT 1 FROM pages WHERE id = ? AND trashed_at IS NULL', p.parent_id);
      if (!parentOk) this.db.run('UPDATE pages SET parent_id = NULL WHERE id = ?', id);
      this.db.run('UPDATE pages SET trashed_at = NULL, trash_root = NULL WHERE trash_root = ? AND id IN (WITH RECURSIVE d(id) AS (SELECT ? UNION SELECT c.id FROM pages c JOIN d ON c.parent_id = d.id) SELECT id FROM d)', p.trash_root, id);
    });
    this.emit({ type: 'tree', space: p.space_id });
  }
  /** Removes a trashed page for good and returns the ids of its files, so they can be removed from disk. */
  erase(actor: Actor, id: string): string[] {
    const p = this.access.page(actor, id, 2, true);
    if (!p.trashed_at) throw new Fail(400, 'Move the page to the trash first.');
    const files = this.db.tx(() => {
      const ids = this.db.all<{ id: string }>('SELECT id FROM pages WHERE trash_root = ?', id).map((r) => r.id);
      if (!ids.includes(id)) throw new Fail(400, 'Delete the page it was trashed with instead.');
      const found = this.db.all<{ id: string }>(`SELECT id FROM files WHERE page_id IN (${marks(ids.length)})`, ...ids).map((f) => f.id);
      this.db.run(`DELETE FROM pages WHERE id IN (${marks(ids.length)})`, ...ids);
      return found;
    });
    log(this.db, actor, 'page.erased', p.title);
    this.emit({ type: 'tree', space: p.space_id });
    return files;
  }

  // ---------- history ----------

  history(actor: Actor, id: string) {
    this.access.page(actor, id);
    return this.db.all<any>(`SELECT r.id, r.title, r.via, r.note, r.saved_at at, length(r.body) size, ${PERSON('r', 'user_id')} who FROM revisions r WHERE page_id = ? ORDER BY id DESC LIMIT 300`, id).map((r) => ({ ...r, who: person(r.who) }));
  }
  version(actor: Actor, id: string, rev: number) {
    this.access.page(actor, id);
    const r = this.db.get<any>('SELECT id, title, body, saved_at at FROM revisions WHERE page_id = ? AND id = ?', id, rev);
    if (!r) throw notFound('That version');
    const before = this.db.get<{ body: string }>('SELECT body FROM revisions WHERE page_id = ? AND id < ? ORDER BY id DESC LIMIT 1', id, rev);
    return { ...r, before: before?.body ?? '' };
  }
  goBack(actor: Actor, id: string, rev: number) {
    const v = this.version(actor, id, rev);
    this.write(actor, id, () => v.body, `Went back to the version from ${new Date(v.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  }

  // ---------- suggestions ----------

  /** Saves an edit for a person to accept or decline. Used by AI keys that may suggest but not write. */
  suggest(actor: Actor, input: { page?: string; space?: string; parent?: string | null; title?: string; body: string; note?: string }): string {
    if (actor.scope === 'read') throw new Fail(403, 'This access key can only read.');
    const page = input.page ? this.access.page(actor, input.page) : null;
    const space = page?.space_id ?? input.space;
    if (!space || !this.access.space(actor.user, space)) throw notFound('That space');
    if (input.parent && this.access.page(actor, input.parent).space_id !== space) throw new Fail(400, 'The parent page is in a different space.');
    if (input.body.length > MAX_BODY) throw new Fail(413, 'That page is too long. Split it into smaller pages.');
    const base = page ? this.live.text(page.id) : '';
    const body = input.body.replace(/\r\n?/g, '\n');
    if (page && base === body) throw new Fail(400, 'That suggestion does not change anything.');
    const id = newId();
    this.db.run('INSERT INTO suggestions (id, kind, space_id, page_id, parent_id, title, base, body, note, user_id, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, page ? 'edit' : 'new', space, page?.id ?? null, input.parent ?? null, page?.title ?? cleanTitle(input.title ?? ''), base, body, (input.note ?? '').slice(0, 500), actor.user.id, actor.via, Date.now());
    if (page) {
      this.emit({ type: 'page', space, page: page.id });
      if (page.owner_id && page.owner_id !== actor.user.id) this.tell(page.owner_id, 'suggestion', page.id, actor.user.id);
      this.happened('suggestion', page.id, actor.user.name, actor.via, input.note ?? '');
    }
    this.emit({ type: 'suggestions', space });
    return id;
  }
  suggestions(actor: Actor, pageId?: string) {
    if (pageId) this.access.page(actor, pageId);
    const spaces = [...this.access.spaces(actor.user)].filter(([, level]) => level >= (pageId ? 1 : 2)).map(([id]) => id);
    if (!spaces.length) return [];
    return this.db.all<any>(`SELECT g.id, g.kind, g.page_id page, g.title, g.note, g.via, g.created_at at, g.base, g.body, s.name space, ${PERSON('g', 'user_id')} who
      FROM suggestions g JOIN spaces s ON s.id = g.space_id LEFT JOIN pages p ON p.id = g.page_id
      WHERE g.status = 'open' AND (g.page_id IS NULL OR p.trashed_at IS NULL) AND g.space_id IN (${marks(spaces.length)}) ${pageId ? 'AND g.page_id = ?' : ''} ORDER BY g.created_at DESC LIMIT 100`, ...spaces, ...(pageId ? [pageId] : []))
      .map((g) => ({ ...g, who: person(g.who) }));
  }
  decide(actor: Actor, id: string, accept: boolean): string | null {
    const g = this.db.get<any>("SELECT * FROM suggestions WHERE id = ? AND status = 'open'", id);
    if (!g || !this.access.space(actor.user, g.space_id)) throw notFound('That suggestion');
    this.access.needSpace(actor, g.space_id, 2);
    let page: string | null = g.page_id;
    if (accept && g.kind === 'edit') {
      this.write(actor, g.page_id, (now) => merge(g.base, g.body, now), `Accepted a suggestion${g.via === 'ai' ? ' from AI' : ''}${g.note ? `: ${g.note}` : ''}`);
    } else if (accept) {
      const parent = g.parent_id && this.db.get('SELECT 1 FROM pages WHERE id = ? AND trashed_at IS NULL AND space_id = ?', g.parent_id, g.space_id) ? g.parent_id : null;
      page = this.create(actor, { space: g.space_id, parent, title: g.title, body: g.body });
    }
    this.db.run('UPDATE suggestions SET status = ?, closed_at = ?, closed_by = ?, page_id = coalesce(page_id, ?) WHERE id = ?', accept ? 'accepted' : 'declined', Date.now(), actor.user.id, page, id);
    this.emit({ type: 'suggestions', space: g.space_id });
    if (page) this.emit({ type: 'page', space: g.space_id, page });
    return page;
  }

  // ---------- comments and notices ----------

  comments(actor: Actor, pageId: string) {
    this.access.page(actor, pageId);
    return this.db.all<any>(`SELECT c.id, c.thread_id thread, c.body, c.quote, c.resolved, c.created_at at, c.edited_at edited, ${PERSON('c', 'user_id')} who FROM comments c WHERE page_id = ? ORDER BY created_at, rowid`, pageId)
      .map((c) => ({
        ...c, resolved: !!c.resolved, who: person(c.who),
        reactions: this.db.all<any>('SELECT r.emoji, count(*) count, max(r.user_id = ?) mine, group_concat(u.name, \', \') names FROM reactions r JOIN users u ON u.id = r.user_id WHERE r.comment_id = ? GROUP BY r.emoji ORDER BY min(r.rowid)', actor.user.id, c.id).map((r) => ({ ...r, mine: !!r.mine })),
      }));
  }
  comment(actor: Actor, pageId: string, input: { body: unknown; quote?: string; thread?: string | null }): string {
    const page = this.access.page(actor, pageId);
    if (actor.scope === 'read') throw new Fail(403, 'This access key can only read.');
    const body = goodText(input.body, 'Comment', 10_000);
    if (input.thread && !this.db.get('SELECT 1 FROM comments WHERE id = ? AND page_id = ? AND thread_id IS NULL', input.thread, pageId)) throw notFound('That comment');
    const id = newId();
    this.db.run('INSERT INTO comments (id, page_id, thread_id, user_id, body, quote, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, pageId, input.thread ?? null, actor.user.id, body, String(input.quote ?? '').slice(0, 500), Date.now());
    const told = new Set<string>([actor.user.id]);
    const tell = (userId: string | null, kind: string) => { if (userId && !told.has(userId) && this.canSee(userId, page.space_id)) { told.add(userId); this.tell(userId, kind, pageId, actor.user.id); } };
    for (const u of this.db.all<{ id: string; name: string }>('SELECT id, name FROM users WHERE disabled = 0')) if (body.toLowerCase().includes(`@${u.name.toLowerCase()}`)) tell(u.id, 'mention');
    if (input.thread) for (const c of this.db.all<{ user_id: string }>('SELECT DISTINCT user_id FROM comments WHERE id = ? OR thread_id = ?', input.thread, input.thread)) tell(c.user_id, 'reply');
    tell(page.owner_id ?? page.created_by, 'comment');
    this.emit({ type: 'comments', space: page.space_id, page: pageId });
    this.happened('comment', pageId, actor.user.name, actor.via, body);
    return id;
  }
  react(actor: Actor, id: string, emoji: unknown, on: boolean) {
    const c = this.db.get<{ page_id: string }>('SELECT page_id FROM comments WHERE id = ?', id);
    if (!c) throw notFound('That comment');
    const page = this.access.page(actor, c.page_id);
    if (actor.scope !== 'full') throw new Fail(403, 'Access keys cannot change comments.');
    if (typeof emoji !== 'string' || !/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]{0,10}$/u.test(emoji)) throw new Fail(400, 'Choose an emoji.');
    if (on) this.db.run('INSERT OR IGNORE INTO reactions VALUES (?, ?, ?)', id, actor.user.id, emoji); else this.db.run('DELETE FROM reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?', id, actor.user.id, emoji);
    this.emit({ type: 'comments', space: page.space_id, page: c.page_id });
  }
  changeComment(actor: Actor, id: string, input: { body?: unknown; resolved?: boolean } | null) {
    const c = this.db.get<any>('SELECT id, page_id, user_id, thread_id FROM comments WHERE id = ?', id);
    if (!c) throw notFound('That comment');
    const page = this.access.page(actor, c.page_id);
    if (actor.scope !== 'full') throw new Fail(403, 'Access keys cannot change comments.');
    const mine = c.user_id === actor.user.id;
    const level = this.access.space(actor.user, page.space_id);
    if (input === null) {
      if (!mine && level < 3) throw new Fail(403, 'You can only delete your own comments.');
      this.db.run('DELETE FROM comments WHERE id = ?', id);
    } else {
      if (input.body !== undefined) {
        if (!mine) throw new Fail(403, 'You can only edit your own comments.');
        this.db.run('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?', goodText(input.body, 'Comment', 10_000), Date.now(), id);
      }
      if (input.resolved !== undefined) {
        if (!mine && level < 2) throw new Fail(403, 'Only people who can edit this page can resolve comments.');
        this.db.run('UPDATE comments SET resolved = ? WHERE id = ?', input.resolved ? 1 : 0, c.thread_id ?? id);
      }
    }
    this.emit({ type: 'comments', space: page.space_id, page: c.page_id });
  }

  tell(userId: string, kind: string, pageId: string, actorId: string | null) {
    this.db.run('INSERT INTO notices (user_id, kind, page_id, actor_id, at) VALUES (?, ?, ?, ?, ?)', userId, kind, pageId, actorId, Date.now());
    this.emit({ type: 'notices', user: userId });
  }
  notices(user: User) {
    const spaces = [...this.access.spaces(user).keys()];
    if (!spaces.length) return [];
    return this.db.all<any>(`SELECT n.id, n.kind, n.at, n.read, n.mailed, p.id page, p.title, p.icon, ${PERSON('n', 'actor_id')} who FROM notices n JOIN pages p ON p.id = n.page_id
      WHERE n.user_id = ? AND p.trashed_at IS NULL AND p.space_id IN (${marks(spaces.length)}) ORDER BY n.id DESC LIMIT 50`, user.id, ...spaces).map((n) => ({ ...n, read: !!n.read, who: person(n.who) }));
  }
  /** Tells page owners, once per round, when a page is overdue for a check. */
  remind() {
    for (const p of this.db.all<any>('SELECT id, owner_id, space_id FROM pages WHERE trashed_at IS NULL AND owner_id IS NOT NULL AND review_days IS NOT NULL AND reminded_at IS NULL AND coalesce(checked_at, created_at) + review_days * 86400000 < ?', Date.now())) {
      this.db.run('UPDATE pages SET reminded_at = ? WHERE id = ?', Date.now(), p.id);
      this.happened('due', p.id, '', 'web');
      if (this.canSee(p.owner_id, p.space_id)) this.tell(p.owner_id, 'due', p.id, null);
    }
  }
}

const COMMON = new Set('all any new now off one out own per say see set two way yes and are but can did for get had has her him his how its may not our she the too use was who why you about above after again also been before being below between both cannot come could does doing done down each find from have having here into just know like made make many more most much must need only other over same should some such take tell than that their them then there these they this those through under until very want were what when where which while will with would your'.split(' '));

/** The parts of a long page that hold the most of these words, in their original order. */
export function excerpt(body: string, words: string[], max: number): string {
  if (body.length <= max) return body;
  const parts = body.split(/\n(?=#{1,6} |\n)/).flatMap((p) => p.match(/[\s\S]{1,900}/g) ?? []);
  const scored = parts.map((text, i) => { const low = text.toLowerCase(); return { text, i, score: words.reduce((n, w) => n + (low.includes(w) ? 1 : 0), 0) + (i === 0 ? 0.5 : 0) }; });
  const pick: typeof scored = [];
  let size = 0;
  for (const p of [...scored].sort((a, b) => b.score - a.score || a.i - b.i)) { if (size + p.text.length > max) continue; pick.push(p); size += p.text.length; }
  return pick.sort((a, b) => a.i - b.i).map((p, n) => (n && p.i !== pick[n - 1]!.i + 1 ? `[…]\n${p.text}` : p.text)).join('\n');
}

export function cleanTitle(v: unknown): string {
  return (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled';
}

/** Puts a suggested edit onto text that may have changed since. Fails rather than guessing when the same lines moved. */
export function merge(base: string, wanted: string, now: string): string {
  if (now === base) return wanted;
  const lf = (s: string) => (s.endsWith('\n') ? s : `${s}\n`);
  const patch = parsePatch(createTwoFilesPatch('a', 'b', lf(base), lf(wanted), '', '', { context: 2 }));
  const out = patch.length === 1 ? applyPatch(lf(now), patch[0]!, { fuzzFactor: 0 }) : false;
  if (out === false) throw new Fail(409, 'The same part of this page has changed since the suggestion was made. Copy what you need from the suggestion, then decline it.');
  return now.endsWith('\n') ? out : out.replace(/\n$/, '');
}
