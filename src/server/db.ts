import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
    password TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','admin','member','guest')),
    color TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK (role IN ('admin','member','guest')),
    created_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE tokens (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL CHECK (scope IN ('read','suggest','write')),
    created_at INTEGER NOT NULL, used_at INTEGER
  );

  CREATE TABLE spaces (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '', about TEXT NOT NULL DEFAULT '',
    private INTEGER NOT NULL DEFAULT 0, team_role TEXT NOT NULL DEFAULT 'edit' CHECK (team_role IN ('view','edit')),
    position REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE space_members (
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('view','edit','manage')), PRIMARY KEY (space_id, user_id)
  );

  CREATE TABLE pages (
    n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
    position REAL NOT NULL, title TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    live BLOB, is_template INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id), updated_by TEXT REFERENCES users(id), updated_via TEXT NOT NULL DEFAULT 'web',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    owner_id TEXT REFERENCES users(id), review_days INTEGER, checked_at INTEGER, reminded_at INTEGER,
    trashed_at INTEGER, trash_root TEXT
  );
  CREATE INDEX pages_tree ON pages (space_id, parent_id, position);
  CREATE INDEX pages_recent ON pages (updated_at);

  CREATE TABLE revisions (
    id INTEGER PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, user_id TEXT REFERENCES users(id), via TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL, saved_at INTEGER NOT NULL
  );
  CREATE INDEX revisions_page ON revisions (page_id, id);

  CREATE TABLE stamps (
    id INTEGER PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id), at INTEGER NOT NULL
  );
  CREATE INDEX stamps_page ON stamps (page_id, id);

  CREATE TABLE tags (page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (page_id, tag));
  CREATE INDEX tags_tag ON tags (tag);
  CREATE TABLE links (from_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, to_id TEXT, to_title TEXT);
  CREATE INDEX links_from ON links (from_id);
  CREATE INDEX links_to ON links (to_id);
  CREATE TABLE stars (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, PRIMARY KEY (user_id, page_id));
  CREATE TABLE visits (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY (user_id, page_id));

  CREATE TABLE comments (
    id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    thread_id TEXT REFERENCES comments(id) ON DELETE CASCADE, user_id TEXT REFERENCES users(id),
    body TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', resolved INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, edited_at INTEGER
  );
  CREATE INDEX comments_page ON comments (page_id, created_at);

  CREATE TABLE files (
    id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, user_id TEXT REFERENCES users(id), created_at INTEGER NOT NULL
  );
  CREATE INDEX files_page ON files (page_id);

  CREATE TABLE shares (
    id TEXT PRIMARY KEY, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    subpages INTEGER NOT NULL DEFAULT 0, password TEXT, expires_at INTEGER,
    created_by TEXT REFERENCES users(id), created_at INTEGER NOT NULL
  );

  CREATE TABLE suggestions (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('edit','new')),
    space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, page_id TEXT REFERENCES pages(id) ON DELETE CASCADE,
    parent_id TEXT, title TEXT NOT NULL, base TEXT NOT NULL, body TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    user_id TEXT REFERENCES users(id), via TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','declined')),
    created_at INTEGER NOT NULL, closed_at INTEGER, closed_by TEXT REFERENCES users(id)
  );
  CREATE INDEX suggestions_open ON suggestions (status, space_id);

  CREATE TABLE notices (
    id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    page_id TEXT REFERENCES pages(id) ON DELETE CASCADE, actor_id TEXT REFERENCES users(id), at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX notices_user ON notices (user_id, id);
  CREATE TABLE activity (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '');

  CREATE VIRTUAL TABLE pages_fts USING fts5(title, body, content='pages', content_rowid='n', tokenize='trigram');
  CREATE TRIGGER pages_ai AFTER INSERT ON pages BEGIN INSERT INTO pages_fts(rowid, title, body) VALUES (new.n, new.title, new.body); END;
  CREATE TRIGGER pages_ad AFTER DELETE ON pages BEGIN INSERT INTO pages_fts(pages_fts, rowid, title, body) VALUES ('delete', old.n, old.title, old.body); END;
  CREATE TRIGGER pages_au AFTER UPDATE OF title, body ON pages BEGIN
    INSERT INTO pages_fts(pages_fts, rowid, title, body) VALUES ('delete', old.n, old.title, old.body);
    INSERT INTO pages_fts(rowid, title, body) VALUES (new.n, new.title, new.body);
  END;
  `,
  `
  ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT '';
  ALTER TABLE users ADD COLUMN email_notices INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE users ADD COLUMN totp TEXT;
  ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN outside INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE recovery_codes (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL, PRIMARY KEY (user_id, hash));
  CREATE TABLE identities (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY (provider, subject));
  CREATE TABLE resets (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);

  CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at INTEGER NOT NULL);
  CREATE TABLE group_members (group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (group_id, user_id));
  CREATE TABLE space_groups (space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('view','edit','manage')), PRIMARY KEY (space_id, group_id));

  CREATE TABLE follows (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, PRIMARY KEY (user_id, page_id));
  CREATE TABLE reactions (comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, emoji TEXT NOT NULL, PRIMARY KEY (comment_id, user_id, emoji));
  ALTER TABLE notices ADD COLUMN mailed INTEGER NOT NULL DEFAULT 0;
  UPDATE notices SET mailed = 1;

  CREATE TABLE hooks (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('slack','mattermost','discord','teams','webhook')), name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL DEFAULT '',
    space_id TEXT REFERENCES spaces(id) ON DELETE CASCADE, events TEXT NOT NULL, last_at INTEGER, last_result TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
  );
  CREATE TABLE outbox (id INTEGER PRIMARY KEY, hook_id TEXT NOT NULL REFERENCES hooks(id) ON DELETE CASCADE, event TEXT NOT NULL, due_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
  `,
];

export type Row = Record<string, any>;

export class Db {
  readonly raw: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  private depth = 0;

  constructor(readonly dir: string) {
    mkdirSync(join(dir, 'files'), { recursive: true });
    this.raw = new DatabaseSync(join(dir, 'quillhouse.db'));
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const { user_version: at } = this.raw.prepare('PRAGMA user_version').get() as { user_version: number };
    if (at > MIGRATIONS.length) throw new Error('This data folder was written by a newer version of Quillhouse. Update Quillhouse, then start it again.');
    for (let v = at; v < MIGRATIONS.length; v++) {
      this.tx(() => this.raw.exec(`${MIGRATIONS[v]}; PRAGMA user_version = ${v + 1};`));
    }
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) this.cache.set(sql, (s = this.raw.prepare(sql)));
    return s;
  }
  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined { return this.stmt(sql).get(...args) as T | undefined; }
  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] { return this.stmt(sql).all(...args) as T[]; }
  run(sql: string, ...args: SQLInputValue[]) { return this.stmt(sql).run(...args); }

  /** Runs `fn` in one transaction. Nested calls join the outer one. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }

  setting(key: string): string | undefined { return this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value; }
  json<T>(key: string, fallback: T): T { const v = this.setting(key); return v === undefined ? fallback : { ...fallback, ...JSON.parse(v) }; }
  setSetting(key: string, value: string) { this.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value); }
  close() { this.raw.close(); }
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
/** A short random id that is easy to read aloud. */
export function newId(length = 10): string {
  let out = '';
  while (out.length < length) for (const b of randomBytes(length * 2)) if (b < 248 && out.length < length) out += ALPHABET[b % 31];
  return out;
}

export const marks = (n: number) => Array(n).fill('?').join(',');
