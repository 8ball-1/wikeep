import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { DatabaseSync as Database } from 'node:sqlite';

// The heavy questions, answered in a thread of their own. It opens the same data for reading only,
// and works out for itself what the person asking may see, so nothing here can be changed or leaked.
const warn = process.emitWarning.bind(process);
process.emitWarning = ((w: any, ...rest: any[]) => { if (!/SQLite is an experimental/.test(String(w?.message ?? w))) (warn as any)(w, ...rest); }) as typeof process.emitWarning;

const { DatabaseSync } = await import('node:sqlite');
const { Db } = await import('./db.ts');
const { Access, Fail } = await import('./core.ts');
const { Pages } = await import('./pages.ts');

const db = new Db(workerData.dir, { readOnly: true });
const pages = new Pages(db, new Access(db), null);

/** Moves finished changes from the journal into the main file. It needs a connection that may write, and must not hold up anyone who is. */
let keeper: Database | undefined;
const tidy = () => { keeper ??= new DatabaseSync(join(workerData.dir, 'wiki.db')); keeper.prepare('PRAGMA wal_checkpoint(PASSIVE)').get(); };

parentPort!.on('message', ({ n, what, args }: { n: number; what: 'search' | 'tidy'; args: [any, any] }) => {
  if (what === 'tidy') { try { tidy(); } catch { /* tried again soon */ } return; }
  try {
    db.look();
    parentPort!.postMessage({ n, result: pages[what](...args) });
  } catch (e) { parentPort!.postMessage({ n, error: { status: e instanceof Fail ? e.status : 0, message: (e as Error).message } }); }
});
