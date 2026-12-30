import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Makes sure only one Wikeep uses a data folder. Two would each keep pages in memory and write over each other's changes.
 * The system lets go of the lock by itself when a program ends, however it ends, so a crash never leaves one behind.
 */
export async function claim(dir: string, wait = 15_000): Promise<(() => void) | null> {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'running.lock'));
  db.exec('PRAGMA busy_timeout = 0');
  // When a new version takes over, the old one may still be saving and closing.
  for (const end = Date.now() + wait; ;) {
    try { db.exec('BEGIN EXCLUSIVE'); break; } catch (e) {
      if (!/locked|busy/i.test((e as Error).message)) { db.close(); throw e; }
      if (Date.now() >= end) { db.close(); return null; }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return () => { try { db.exec('ROLLBACK'); db.close(); } catch { /* already gone */ } };
}
