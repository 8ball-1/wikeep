import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';
import type { Db } from './db.ts';
import { backup } from './files.ts';

export interface Copy { name: string; made: string; pages: number; files: number; bytes: number; fileBytes: number }
const DAY = /^\d{4}-\d\d-\d\d$/;

/** Full copies of the wiki, made every day in a program of their own so that nobody has to wait for them. */
export class Copies {
  busy: Promise<void> | null = null;
  /** What went wrong last time, until a copy succeeds. */
  trouble = '';
  constructor(private db: Db, private program?: string) {}
  get where() { return join(this.db.dir, 'backups'); }
  get settings() { return this.db.json('copies', { daily: false, keep: 7 }); }

  list(): Copy[] {
    if (!existsSync(this.where)) return [];
    return readdirSync(this.where).filter((d) => DAY.test(d) && existsSync(join(this.where, d, 'wiki.db'))).sort().reverse().map((name) => {
      try { return { name, ...JSON.parse(readFileSync(join(this.where, name, 'about.json'), 'utf8')) }; } catch { return { name, made: `${name}T00:00:00.000Z`, pages: 0, files: 0, bytes: 0, fileBytes: 0 }; }
    });
  }

  /** Makes today's copy if there is none yet. */
  daily() { if (this.settings.daily && !this.busy && !this.list().some((c) => c.name === today())) void this.make().catch(() => {}); }

  /** Makes today's copy now, in place of any earlier one from today. */
  make(): Promise<void> {
    this.busy ??= this.run().then(() => { this.trouble = ''; }, (e: Error) => { this.trouble = e.message; console.error(`The copy failed: ${e.message}`); throw e; }).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async run() {
    const [fresh, dir] = [join(this.where, `${today()}.new`), join(this.where, today())];
    rmSync(fresh, { recursive: true, force: true });
    if (this.program) await this.elsewhere(fresh); else backup(this.db, fresh);
    rmSync(dir, { recursive: true, force: true });
    renameSync(fresh, dir);
    for (const old of this.list().slice(Math.max(1, this.settings.keep))) rmSync(join(this.where, old.name), { recursive: true, force: true });
  }
  private elsewhere(dir: string) {
    return new Promise<void>((done, fail) => {
      const p = spawn(process.execPath, [this.program!, 'backup', dir, '--data', this.db.dir], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let said = '';
      p.stderr.on('data', (d) => { said = (said + d).slice(-2000); });
      p.on('error', fail);
      p.on('spawn', () => { try { setPriority(p.pid!, constants.priority.PRIORITY_LOW); } catch { /* not allowed here */ } });
      p.on('close', (code) => (code === 0 ? done() : fail(new Error(said.trim().split('\n').pop() || `It stopped with code ${code}`))));
    });
  }
}
const today = () => new Date().toISOString().slice(0, 10);
