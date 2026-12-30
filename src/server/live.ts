import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as sync from 'y-protocols/sync';
import * as presence from 'y-protocols/awareness';
import * as enc from 'lib0/encoding';
import * as dec from 'lib0/decoding';
import { type Access, type Actor, Fail, type User } from './core.ts';
import type { Db } from './db.ts';
import { smallestEdit } from '../shared/text.ts';

const SYNC = 0;
const PRESENCE = 1;
const SAVED = 2;
export const MAX_BODY = 2_000_000;

interface Peer { ws: WebSocket; user: User; canEdit: boolean; clients: Set<number>; alive: boolean }

export type OnSaved = (pageId: string, body: string, actor: { userId: string; via: Actor['via'] }, opts: { newRevision: boolean; note: string }) => void;

/** One open page. The Y.Doc is the single source of truth while the page is open. */
class Room {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('body');
  readonly presence = new presence.Awareness(this.doc);
  readonly peers = new Set<Peer>();
  lastEditor: string | null = null;
  dirtySince = 0;
  timer: NodeJS.Timeout | undefined;
  constructor(readonly id: string) { this.presence.setLocalState(null); }
}

export class Live {
  private rooms = new Map<string, Room>();
  private beat: NodeJS.Timeout;
  onSaved: OnSaved = () => {};
  onPresence: (pageId: string) => void = () => {};

  constructor(private db: Db, private access: Access) {
    this.beat = setInterval(() => {
      for (const room of this.rooms.values()) for (const p of room.peers) {
        if (!p.alive) { p.ws.terminate(); continue; }
        p.alive = false;
        p.ws.ping();
      }
    }, 30_000);
    this.beat.unref();
  }

  private open(id: string): Room {
    let room = this.rooms.get(id);
    if (room) return room;
    const row = this.db.get<{ body: string; live: Uint8Array | null }>('SELECT body, live FROM pages WHERE id = ?', id);
    if (!row) throw new Fail(404, 'That page does not exist.');
    room = new Room(id);
    if (row.live) Y.applyUpdate(room.doc, new Uint8Array(row.live));
    // The saved text wins if the two ever disagree, so nothing on screen can differ from what search and exports see.
    const edit = smallestEdit(room.text.toString(), row.body);
    if (edit) this.apply(room, edit);
    const r = room;
    r.doc.on('update', (update: Uint8Array, origin: unknown) => {
      const e = enc.createEncoder();
      enc.writeVarUint(e, SYNC);
      sync.writeUpdate(e, update);
      this.send(r, enc.toUint8Array(e), origin as Peer | null);
      if (origin && typeof origin === 'object' && 'user' in origin) {
        r.lastEditor = (origin as Peer).user.id;
        this.saveSoon(r);
      }
    });
    r.presence.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
      if (origin && typeof origin === 'object' && 'clients' in origin) {
        for (const c of added!) (origin as Peer).clients.add(c);
        for (const c of removed!) (origin as Peer).clients.delete(c);
      }
      const e = enc.createEncoder();
      enc.writeVarUint(e, PRESENCE);
      enc.writeVarUint8Array(e, presence.encodeAwarenessUpdate(r.presence, [...added!, ...updated!, ...removed!]));
      this.send(r, enc.toUint8Array(e), null);
    });
    this.rooms.set(id, r);
    return r;
  }

  private apply(room: Room, edit: { at: number; remove: number; insert: string }, origin: unknown = 'server') {
    room.doc.transact(() => {
      if (edit.remove) room.text.delete(edit.at, edit.remove);
      if (edit.insert) room.text.insert(edit.at, edit.insert);
    }, origin);
  }

  private send(room: Room, data: Uint8Array, except: Peer | null) {
    for (const p of room.peers) if (p !== except && p.ws.readyState === 1) p.ws.send(data);
  }

  private saveSoon(room: Room) {
    room.dirtySince ||= Date.now();
    clearTimeout(room.timer);
    room.timer = setTimeout(() => this.save(room), Date.now() - room.dirtySince > 4000 ? 0 : 700);
  }

  private save(room: Room, by?: { userId: string; via: Actor['via'] }, newRevision = false, note = '') {
    clearTimeout(room.timer);
    if (!room.dirtySince && !by) return;
    room.dirtySince = 0;
    const body = room.text.toString();
    this.db.tx(() => {
      this.db.run('UPDATE pages SET live = ? WHERE id = ?', Y.encodeStateAsUpdate(room.doc), room.id);
      const before = this.db.get<{ body: string }>('SELECT body FROM pages WHERE id = ?', room.id);
      if (before && (before.body !== body || newRevision)) this.onSaved(room.id, body, by ?? { userId: room.lastEditor!, via: 'web' }, { newRevision, note });
    });
    // Tells each editor which of their keystrokes are now safely stored.
    const e = enc.createEncoder();
    enc.writeVarUint(e, SAVED);
    enc.writeVarUint8Array(e, Y.encodeStateVector(room.doc));
    this.send(room, enc.toUint8Array(e), null);
  }

  private closeIfEmpty(room: Room) {
    if (room.peers.size) return;
    this.save(room);
    room.presence.destroy();
    room.doc.destroy();
    this.rooms.delete(room.id);
  }

  /** The newest text, including edits that are still being typed. */
  text(id: string): string {
    const room = this.rooms.get(id);
    return room ? room.text.toString() : this.db.get<{ body: string }>('SELECT body FROM pages WHERE id = ?', id)?.body ?? '';
  }

  /** Changes a page from outside the editor. People who are typing keep their cursors and their words. */
  change(id: string, actor: Actor, make: (now: string) => string, note = ''): string {
    const room = this.open(id);
    try {
      if (room.dirtySince) this.save(room);
      const next = make(room.text.toString()).replace(/\r\n?/g, '\n');
      if (next.length > MAX_BODY) throw new Fail(413, 'That page is too long. Split it into smaller pages.');
      const edit = smallestEdit(room.text.toString(), next);
      if (edit) {
        this.apply(room, edit);
        this.save(room, { userId: actor.user.id, via: actor.via }, true, note);
      }
      return next;
    } finally {
      this.closeIfEmpty(room);
    }
  }

  editors(id: string): { id: string; name: string; color: string }[] {
    const seen = new Map<string, { id: string; name: string; color: string }>();
    for (const p of this.rooms.get(id)?.peers ?? []) if (p.canEdit) seen.set(p.user.id, { id: p.user.id, name: p.user.name, color: p.user.color });
    return [...seen.values()];
  }

  join(ws: WebSocket, _req: IncomingMessage, actor: Actor, pageId: string) {
    const page = this.access.page(actor, pageId);
    const room = this.open(pageId);
    const peer: Peer = { ws, user: actor.user, canEdit: this.access.space(actor.user, page.space_id) >= 2, clients: new Set(), alive: true };
    room.peers.add(peer);
    ws.binaryType = 'nodebuffer';
    ws.on('pong', () => { peer.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      room.peers.delete(peer);
      presence.removeAwarenessStates(room.presence, [...peer.clients], 'left');
      this.closeIfEmpty(room);
      this.onPresence(pageId);
    });
    ws.on('message', (raw: Buffer) => {
      peer.alive = true;
      try { this.receive(room, peer, new Uint8Array(raw)); } catch { ws.close(1003, 'Unreadable message'); }
    });

    const hello = enc.createEncoder();
    enc.writeVarUint(hello, SYNC);
    sync.writeSyncStep1(hello, room.doc);
    ws.send(enc.toUint8Array(hello));
    const here = [...room.presence.getStates().keys()];
    if (here.length) {
      const e = enc.createEncoder();
      enc.writeVarUint(e, PRESENCE);
      enc.writeVarUint8Array(e, presence.encodeAwarenessUpdate(room.presence, here));
      ws.send(enc.toUint8Array(e));
    }
    this.onPresence(pageId);
  }

  private receive(room: Room, peer: Peer, data: Uint8Array) {
    const d = dec.createDecoder(data);
    const kind = dec.readVarUint(d);
    if (kind === SYNC) {
      const step = dec.readVarUint(d);
      if (step === sync.messageYjsSyncStep1) {
        const e = enc.createEncoder();
        enc.writeVarUint(e, SYNC);
        sync.readSyncStep1(d, e, room.doc);
        peer.ws.send(enc.toUint8Array(e));
      } else if (peer.canEdit) {
        const update = dec.readVarUint8Array(d);
        if (room.text.length + update.length > MAX_BODY * 2) return peer.ws.close(1009, 'Page too long');
        Y.applyUpdate(room.doc, update, peer);
      }
    } else if (kind === PRESENCE) {
      // The name and color always come from the signed-in account, never from the browser.
      const { id, name, color } = peer.user;
      const update = presence.modifyAwarenessUpdate(dec.readVarUint8Array(d), (s: any) => (s && peer.canEdit ? { cursor: s.cursor, user: { id, name, color } } : null));
      presence.applyAwarenessUpdate(room.presence, update, peer);
    }
  }

  /** Call after any change to roles, members or pages: people who lost access are disconnected at once. */
  recheck(byId: (id: string) => User | undefined) {
    for (const room of this.rooms.values()) {
      const page = this.db.get<{ space_id: string; trashed_at: number | null }>('SELECT space_id, trashed_at FROM pages WHERE id = ?', room.id);
      for (const p of [...room.peers]) {
        const user = byId(p.user.id);
        const level = page && !page.trashed_at && user ? this.access.space(user, page.space_id) : 0;
        if (level === 0 || (level >= 2) !== p.canEdit) p.ws.close(4403, 'Access changed');
        else if (user) p.user = user;
      }
    }
  }
  dropUser(userId: string) {
    for (const room of this.rooms.values()) for (const p of [...room.peers]) if (p.user.id === userId) p.ws.close(4401, 'Signed out');
  }

  stop() {
    clearInterval(this.beat);
    this.onPresence = () => {};
    for (const room of [...this.rooms.values()]) {
      this.save(room);
      for (const p of room.peers) p.ws.terminate();
    }
  }
}
