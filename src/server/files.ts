import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { type Access, type Actor, Fail, log } from './core.ts';
import { type Db, newId } from './db.ts';
import type { Pages } from './pages.ts';
import { headingId } from '../shared/text.ts';

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', pdf: 'application/pdf',
};
const cleanName = (n: string) => n.normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.\s]+|[.\s]+$/g, '').slice(0, 120) || 'file';

/** Uploaded files. Kept on disk by id, so a file name from a visitor never becomes a path. */
export class Files {
  constructor(private db: Db, private access: Access) {}
  private path(id: string) { return join(this.db.dir, 'files', id); }

  add(actor: Actor, pageId: string, name: string, data: Uint8Array): { id: string; name: string; url: string } {
    this.access.page(actor, pageId, 2);
    if (!data.length) throw new Fail(400, 'That file is empty.');
    const id = newId(16);
    const safe = cleanName(name);
    writeFileSync(this.path(id), data);
    this.db.run('INSERT INTO files VALUES (?, ?, ?, ?, ?, ?, ?)', id, pageId, safe, TYPES[safe.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', data.length, actor.user.id, Date.now());
    return { id, name: safe, url: `/files/${id}/${encodeURIComponent(safe)}` };
  }
  info(id: string) { return this.db.get<{ id: string; page_id: string; name: string; type: string; size: number }>('SELECT id, page_id, name, type, size FROM files WHERE id = ?', id); }
  open(id: string) { return createReadStream(this.path(id)); }
  bytes(id: string) { return readFileSync(this.path(id)); }
  exists(id: string) { return existsSync(this.path(id)); }
  remove(ids: string[]) { for (const id of ids) rmSync(this.path(id), { force: true }); }
}

// ---------- export ----------

export function exportSpace(db: Db, files: Files, spaceId: string, prefix = ''): Zippable {
  const pages = db.all<any>('SELECT id, parent_id, title, icon, body, updated_at FROM pages WHERE space_id = ? AND trashed_at IS NULL ORDER BY position, n', spaceId);
  const kids = new Map<string | null, any[]>();
  for (const p of pages) { const list = kids.get(p.parent_id) ?? []; list.push(p); kids.set(p.parent_id, list); }
  const where = new Map<string, string>();
  const place = (parent: string | null, dir: string) => {
    const used = new Set<string>();
    for (const p of kids.get(parent) ?? []) {
      let name = cleanName(p.title);
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${cleanName(p.title)} ${i}`;
      used.add(name.toLowerCase());
      where.set(p.id, `${dir}${name}.md`);
      place(p.id, `${dir}${name}/`);
    }
  };
  place(null, prefix);
  const out: Zippable = {};
  for (const p of pages) {
    const path = where.get(p.id);
    if (!path) continue;
    const up = '../'.repeat(path.split('/').length - 1);
    const body = (p.body as string)
      .replace(/\]\(<?\/p\/([a-z0-9]+)[^)\s>]*>?/g, (m, id) => (where.has(id) ? `](${up}${where.get(id)!.split('/').map(encodeURIComponent).join('/')}` : m))
      .replace(/\/files\/([a-z0-9]+)\/([^)\s"'>]+)/g, (m, id, name) => {
        if (!files.info(id) || !files.exists(id)) return m;
        const f = `${prefix}files/${id}-${decodeSafe(name)}`;
        out[f] ??= files.bytes(id);
        return `${up}${f.split('/').map(encodeURIComponent).join('/')}`;
      });
    const tags = db.all<{ tag: string }>('SELECT tag FROM tags WHERE page_id = ?', p.id).map((t) => t.tag);
    const head = [`title: ${JSON.stringify(p.title)}`, ...(p.icon ? [`icon: ${JSON.stringify(p.icon)}`] : []), ...(tags.length ? [`tags: ${JSON.stringify(tags)}`] : []), `updated: ${new Date(p.updated_at).toISOString()}`];
    out[path] = strToU8(`---\n${head.join('\n')}\n---\n\n${body}${body.endsWith('\n') ? '' : '\n'}`);
  }
  return out;
}
export const zip = (tree: Zippable) => zipSync(tree, { level: 6 });
const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

export function writeTree(tree: Zippable, dir: string) {
  for (const [path, data] of Object.entries(tree)) {
    const full = join(dir, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, data as Uint8Array);
  }
}

export function backup(db: Db, dir: string) {
  if (existsSync(join(dir, 'wiki.db'))) throw new Error(`${dir} already holds a backup. Choose a new folder.`);
  mkdirSync(join(dir, 'files'), { recursive: true });
  db.raw.prepare('VACUUM INTO ?').run(join(dir, 'wiki.db'));
  let count = 0;
  for (const f of db.all<{ id: string }>('SELECT id FROM files')) if (existsSync(join(db.dir, 'files', f.id))) { copyFileSync(join(db.dir, 'files', f.id), join(dir, 'files', f.id)); count++; }
  return { files: count, bytes: statSync(join(dir, 'wiki.db')).size };
}

// ---------- import ----------

const MAX_FILES = 20_000;
const MAX_TOTAL = 1024 * 1024 * 1024;

/** Reads a zip of Markdown files and folders into a space. Works with exports from most note and wiki apps. */
export function importZip(db: Db, pages: Pages, files: Files, actor: Actor, spaceId: string, parent: string | null, data: Uint8Array): { pages: number; files: number; skipped: string[] } {
  let total = 0;
  let count = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter: (f) => {
        if (f.name.endsWith('/') || /(^|\/)(__MACOSX|\.git|\.obsidian|\.trash|\.DS_Store)(\/|$)/.test(f.name)) return false;
        if (++count > MAX_FILES || (total += f.originalSize) > MAX_TOTAL) throw new Fail(413, 'That zip is too large. Split it into smaller zips.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof Fail) throw e;
    throw new Fail(400, 'That file is not a zip we can read.');
  }
  const norm = (p: string) => p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.').reduce<string[]>((a, s) => { if (s === '..') a.pop(); else a.push(s); return a; }, []).join('/');
  const all = new Map(Object.entries(entries).map(([k, v]) => [norm(k), v]));
  const docs = [...all.keys()].filter((k) => /\.(md|markdown)$/i.test(k)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!docs.length) throw new Fail(400, 'There are no Markdown (.md) files in that zip.');

  const decoder = new TextDecoder();
  // A leading folder that holds everything adds nothing, so leave it out.
  const tops = new Set(docs.map((d) => (d.includes('/') ? d.split('/')[0] : '')));
  const strip = tops.size === 1 && ![...tops].includes('') ? `${[...tops][0]}/` : '';

  interface Doc { path: string | null; title: string; icon: string; tags: string[]; body: string; id: string }
  const byDir = new Map<string, Doc>(); // folder or page path without .md -> page
  const list: Doc[] = [];
  const result = { pages: 0, files: 0, skipped: [] as string[] };
  const tidy = (s: string) => s.replace(/\s+[0-9a-f]{32}$/i, '').trim() || 'Untitled';

  const ensure = (key: string): Doc | null => {
    if (!key) return null;
    const found = byDir.get(key.toLowerCase());
    if (found) return found;
    const up = key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : '';
    const above = ensure(up);
    const doc: Doc = { path: null, title: tidy(key.split('/').pop()!), icon: '', tags: [], body: '', id: '' };
    doc.id = pages.create(actor, { space: spaceId, parent: above?.id ?? parent, title: doc.title });
    result.pages++;
    byDir.set(key.toLowerCase(), doc);
    list.push(doc);
    return doc;
  };

  db.tx(() => {
    for (const path of docs) {
      const rel = path.slice(strip.length).replace(/\.(md|markdown)$/i, '');
      const index = /(^|\/)(readme|index|_index)$/i.test(rel) && rel.includes('/');
      const doc = ensure(index ? rel.slice(0, rel.lastIndexOf('/')) : rel)!;
      let text = decoder.decode(all.get(path)!).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
      const front = /^---\n([\s\S]*?)\n---\n*/.exec(text);
      if (front) {
        text = text.slice(front[0].length);
        const value = (k: string) => { const m = new RegExp(`^${k}:[ \\t]*(.+)$`, 'm').exec(front[1]!)?.[1]?.trim(); if (!m) return ''; try { return JSON.parse(m); } catch { return m.replace(/^['"]|['"]$/g, ''); } };
        const title = value('title');
        if (typeof title === 'string' && title) doc.title = title;
        const icon = value('icon');
        if (typeof icon === 'string') doc.icon = icon.length <= 16 ? icon : '';
        // Tags are on one line, or below it with a dash in front of each, which is how Obsidian writes them.
        const listed = /^tags:[ \t]*\n((?:[ \t]*-(?:[ \t].*)?(?:\n|$))+)/m.exec(front[1]!)?.[1];
        const tags = listed ? listed.split('\n').map((l) => l.replace(/^[ \t]*-/, '').trim()) : value('tags');
        doc.tags = (Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.replace(/^\[|\]$/g, '').split(/[,\s]+/) : []).map((t: unknown) => String(t).replace(/^['"#]+|['"]+$/g, '').slice(0, 40)).filter(Boolean).slice(0, 30);
      }
      const h1 = /^\s*# +(.+?)\s*#*\n+/.exec(`${text}\n`);
      if (h1 && (h1[1]!.trim().toLowerCase() === doc.title.toLowerCase())) text = text.slice(Math.min(h1[0].length, text.length));
      if (doc.path) { result.skipped.push(path); continue; }
      doc.path = path;
      doc.body = text;
    }
    // Second pass: every page has an id now, so links and pictures can point at the right place.
    const byTitle = new Map(list.map((d) => [d.title.toLowerCase(), d]));
    const byName = new Map([...all.keys()].map((k) => [k.split('/').pop()!.toLowerCase(), k]));
    for (const doc of list) {
      if (!doc.path) continue;
      const dir = doc.path.includes('/') ? doc.path.slice(0, doc.path.lastIndexOf('/') + 1) : '';
      const added = new Map<string, string>();
      const attach = (target: string): string | null => {
        const key = [norm(dir + target), norm(target), byName.get(target.split('/').pop()!.toLowerCase()) ?? ''].find((k) => all.has(k));
        if (!key || /\.(md|markdown)$/i.test(key)) return null;
        if (!added.has(key)) { added.set(key, files.add(actor, doc.id, key.split('/').pop()!, all.get(key)!).url); result.files++; }
        return added.get(key)!;
      };
      const body = doc.body
        .replace(/!\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g, (m, t) => { const url = attach(t.trim()); return url ? `![${t.trim().split('/').pop()}](${url})` : m; })
        .replace(/\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g, (m, t, h, label) => {
          const to = byTitle.get(t.trim().split('/').pop()!.toLowerCase());
          // "#Part#Smaller part" leads to the last one. "#^id" is a paragraph in Obsidian, and Wikeep has no address for that.
          const heading = h?.split('#').pop()!.trim();
          const at = heading && !heading.startsWith('^') ? headingId(heading) : '';
          return to ? `[${label ?? t.trim()}](/p/${to.id}${at ? `#${at}` : ''})` : m;
        })
        .replace(/\]\((<[^>\n]+>|[^)\s]+)((?:\s+"[^"\n]*")?)\)/g, (m, raw: string, extra: string) => {
          const target = decodeSafe(raw.replace(/^<|>$/g, ''));
          if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) return m;
          const [path, hash] = target.split('#') as [string, string?];
          if (/\.(md|markdown)$/i.test(path)) {
            const key = norm(dir + path);
            const to = list.find((d) => d.path === key);
            return to ? `](/p/${to.id}${hash ? `#${hash}` : ''})` : m;
          }
          const url = attach(path);
          return url ? `](${url}${extra})` : m;
        });
      pages.write(actor, doc.id, () => body);
      pages.details(actor, doc.id, { title: doc.title, icon: doc.icon, tags: doc.tags });
    }
  });
  log(db, actor, 'space.imported', `${result.pages} pages, ${result.files} files`);
  return result;
}
