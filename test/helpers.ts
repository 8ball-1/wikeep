import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as sync from 'y-protocols/sync';
import * as enc from 'lib0/encoding';
import * as dec from 'lib0/decoding';
import { createApp, type Options } from '../src/server/app.ts';
import { Db } from '../src/server/db.ts';

export interface Who { get: Call; post: Call; put: Call; patch: Call; del: Call; raw: (path: string, init?: RequestInit) => Promise<Response>; cookie: string }
type Call = (path: string, body?: unknown) => Promise<{ status: number; data: any }>;

export async function wiki(opts: Partial<Options> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wk-'));
  const db = new Db(dir);
  const app = createApp(db, { publicDir: join(dir, 'none'), version: 'test', ...opts });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  const as = (auth: Record<string, string>): Who => {
    const raw = (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...init, headers: { ...auth, ...(init.headers as any) } });
    const call = (method: string): Call => async (path, body) => {
      const r = await raw(`/api${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
      return { status: r.status, data: await r.json().catch(() => null) };
    };
    return { get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE'), raw, cookie: auth['cookie'] ?? '' };
  };
  const nobody = as({});
  const session = async (path: string, body: object) => {
    const r = await nobody.raw(`/api${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    if (r.status !== 200) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    return as({ cookie: r.headers.get('set-cookie')!.split(';')[0]! });
  };
  const password = 'correct horse battery';
  const owner = await session('/setup', { code: app.setupCode, team: 'Test', name: 'Olga Owner', email: 'olga@example.com', password });
  const invite = async (name: string, role = 'member') => {
    const { data } = await owner.post('/invites', { role });
    return session(`/invite/${data.link.split('/').pop()}`, { name, email: `${name.split(' ')[0]!.toLowerCase()}@example.com`, password });
  };
  const id = async (w: Who) => (await w.get('/me')).data.user.id as string;
  const key = async (w: Who, scope: string) => (await w.post('/keys', { name: scope, scope })).data.key as string;
  const team = (await owner.get('/me')).data.spaces[0].id as string;
  const page = async (w: Who, body: object = {}) => { const r = await w.post('/pages', { space: team, title: 'Page', ...body }); if (r.status !== 200) throw new Error(JSON.stringify(r)); return r.data.id as string; };
  return { app, db, dir, base, as, nobody, session, owner, invite, id, key, team, page, password, stop: async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** A tiny editor client that speaks the same protocol as the browser. */
export class Typist {
  doc = new Y.Doc();
  text = this.doc.getText('body');
  ws: WebSocket;
  ready: Promise<void>;
  closed: Promise<number>;
  saved = 0;
  constructor(base: string, page: string, cookie: string, origin = base) {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/live/${page}`, { headers: { cookie, origin } });
    this.ws.binaryType = 'arraybuffer';
    this.closed = new Promise((r) => this.ws.on('close', r));
    this.doc.on('update', (u: Uint8Array, origin2: unknown) => { if (origin2 === this) return; const e = enc.createEncoder(); enc.writeVarUint(e, 0); sync.writeUpdate(e, u); this.ws.send(enc.toUint8Array(e)); });
    this.ready = new Promise((done, fail) => {
      this.ws.on('error', fail);
      this.ws.on('unexpected-response', (_q, r) => fail(new Error(`refused ${r.statusCode}`)));
      this.ws.on('open', () => { const e = enc.createEncoder(); enc.writeVarUint(e, 0); sync.writeSyncStep1(e, this.doc); this.ws.send(enc.toUint8Array(e)); });
      this.ws.on('message', (m: ArrayBuffer) => {
        const d = dec.createDecoder(new Uint8Array(m));
        const kind = dec.readVarUint(d);
        if (kind === 2) this.saved++;
        if (kind !== 0) return;
        const e = enc.createEncoder();
        enc.writeVarUint(e, 0);
        const step = sync.readSyncMessage(d, e, this.doc, this);
        if (enc.length(e) > 1) this.ws.send(enc.toUint8Array(e));
        if (step === 1) done();
      });
    });
    this.ready.catch(() => {});
  }
  stop() { this.ws.close(); }
}
export const until = async (ok: () => boolean | Promise<boolean>, what: string, ms = 5000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error(`Timed out: ${what}`); await new Promise((r) => setTimeout(r, 20)); } };
