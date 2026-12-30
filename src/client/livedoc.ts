import * as Y from 'yjs';
import * as sync from 'y-protocols/sync';
import * as presence from 'y-protocols/awareness';
import * as enc from 'lib0/encoding';
import * as dec from 'lib0/decoding';
import { t } from './lib.ts';

export type LiveStatus = 'connecting' | 'saving' | 'saved' | 'offline' | 'trouble';

/** The page text while it is being edited, shared with everyone else who has it open. */
export class LiveDoc {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('body');
  readonly presence = new presence.Awareness(this.doc);
  status: LiveStatus = 'connecting';
  ready = false;
  private ws: WebSocket | null = null;
  private wait = 500;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(private pageId: string, private onChange: () => void, private onRefused: (reason: string) => void) {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      const e = enc.createEncoder();
      enc.writeVarUint(e, 0);
      sync.writeUpdate(e, update);
      this.send(e);
      if (this.status !== 'trouble' || this.ws?.readyState !== 1) this.mark(this.ws?.readyState === 1 ? 'saving' : 'offline');
    });
    this.presence.on('update', ({ added, updated, removed }: Record<string, number[]>, origin: unknown) => {
      if (origin === this) return;
      const e = enc.createEncoder();
      enc.writeVarUint(e, 1);
      enc.writeVarUint8Array(e, presence.encodeAwarenessUpdate(this.presence, [...added!, ...updated!, ...removed!]));
      this.send(e);
    });
    this.connect();
  }

  private send(e: enc.Encoder) { if (this.ws?.readyState === 1) this.ws.send(enc.toUint8Array(e) as Uint8Array<ArrayBuffer>); }
  private mark(s: LiveStatus) { if (s !== this.status) { this.status = s; this.onChange(); } }
  get unsaved() { return this.status === 'saving' || this.status === 'trouble' || (this.status === 'offline' && this.ready); }

  private connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live/${this.pageId}`);
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      this.wait = 500;
      const e = enc.createEncoder();
      enc.writeVarUint(e, 0);
      sync.writeSyncStep1(e, this.doc);
      this.send(e);
      if (this.presence.getLocalState()) {
        const a = enc.createEncoder();
        enc.writeVarUint(a, 1);
        enc.writeVarUint8Array(a, presence.encodeAwarenessUpdate(this.presence, [this.doc.clientID]));
        this.send(a);
      }
    };
    ws.onmessage = (m) => {
      const d = dec.createDecoder(new Uint8Array(m.data as ArrayBuffer));
      const kind = dec.readVarUint(d);
      if (kind === 0) {
        const e = enc.createEncoder();
        enc.writeVarUint(e, 0);
        const step = sync.readSyncMessage(d, e, this.doc, this);
        if (enc.length(e) > 1) this.send(e);
        if (step === sync.messageYjsSyncStep2) {
          // Anything typed while offline has just been sent as part of the reply above.
          this.ready = true;
          this.mark(this.status === 'offline' && this.mine() ? 'saving' : 'saved');
          this.onChange();
        }
      } else if (kind === 1) {
        presence.applyAwarenessUpdate(this.presence, dec.readVarUint8Array(d), this);
      } else if (kind === 2) {
        const stored = Y.decodeStateVector(dec.readVarUint8Array(d)).get(this.doc.clientID) ?? 0;
        if (stored >= this.mine()) this.mark('saved');
      } else if (kind === 3) this.mark('trouble');
    };
    ws.onclose = (e) => {
      if (this.stopped) return;
      presence.removeAwarenessStates(this.presence, [...this.presence.getStates().keys()].filter((c) => c !== this.doc.clientID), this);
      if (e.code === 4403 || e.code === 4401) { this.stop(); this.onRefused(e.code === 4401 ? t('You were signed out.') : t('Your access to this page changed.')); return; }
      this.mark('offline');
      this.retry = setTimeout(() => this.connect(), this.wait);
      this.wait = Math.min(this.wait * 2, 10_000);
    };
  }
  private mine() { return Y.decodeStateVector(Y.encodeStateVector(this.doc)).get(this.doc.clientID) ?? 0; }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.presence.setLocalState(null);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.presence.destroy();
  }
}
