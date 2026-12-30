import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { constants, crc32, createDeflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Readable } from 'node:stream';

// Reads and writes zip files piece by piece, so neither the size of the zip nor what is in it has to fit in memory.
// Past 4 GB or 65,535 entries the format changes to "zip64", which every current system can open.

const BIG = 0xffffffff;
const MANY = 0xffff;
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const dosTime = (at: number) => { const d = new Date(Math.max(at, Date.UTC(1980, 0, 2))); return u32(((d.getUTCFullYear() - 1980) << 25) | ((d.getUTCMonth() + 1) << 21) | (d.getUTCDate() << 16) | (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1)); };
/** Pictures, sound and the like are already as small as they get. */
const PACKED = /\.(png|jpe?g|gif|webp|avif|mp4|webm|mp3|ogg|zip|gz|7z|rar|docx|xlsx|pptx|pdf|woff2?)$/i;

export class ZipWriter {
  private at = 0;
  private index: Buffer[] = [];
  private count = 0;
  constructor(private out: (chunk: Buffer) => Promise<void> | void) {}
  private async put(b: Buffer) { if (b.length) { this.at += b.length; await this.out(b); } }

  async text(path: string, body: string, when = Date.now()) {
    const raw = Buffer.from(body, 'utf8');
    const data = deflateRawSync(raw, { level: 6 });
    const start = this.at;
    const name = Buffer.from(path, 'utf8');
    const crc = crc32(raw);
    await this.put(Buffer.concat([u32(0x04034b50), u16(20), u16(0x800), u16(8), dosTime(when), u32(crc), u32(data.length), u32(raw.length), u16(name.length), u16(0), name]));
    await this.put(data);
    this.note(name, 0x800, 8, when, crc, data.length, raw.length, start);
  }
  /** Adds a file as it is read. Its size and checksum are written after it, because they are not known before. */
  async file(path: string, from: Readable, size: number, when = Date.now()) {
    const start = this.at;
    const name = Buffer.from(path, 'utf8');
    const method = PACKED.test(path) ? 0 : 8;
    const huge = size > 3.9e9;
    const extra = huge ? Buffer.concat([u16(1), u16(16), u64(0), u64(0)]) : Buffer.alloc(0);
    await this.put(Buffer.concat([u32(0x04034b50), u16(huge ? 45 : 20), u16(0x808), u16(method), dosTime(when), u32(0), u32(huge ? BIG : 0), u32(huge ? BIG : 0), u16(name.length), u16(extra.length), name, extra]));
    const began = this.at;
    let crc = 0;
    let raw = 0;
    const count = async function* () { for await (const c of from) { crc = crc32(c, crc); raw += c.length; yield c as Buffer; } };
    if (method) {
      const pack = createDeflateRaw({ level: constants.Z_BEST_SPEED });
      const fed = (async () => { for await (const c of count()) if (!pack.write(c)) await new Promise((r) => pack.once('drain', r)); pack.end(); })().catch((e) => { pack.destroy(e); });
      for await (const c of pack) await this.put(c as Buffer);
      await fed;
    } else for await (const c of count()) await this.put(c);
    const packed = this.at - began;
    await this.put(Buffer.concat([u32(0x08074b50), u32(crc), huge ? u64(packed) : u32(packed), huge ? u64(raw) : u32(raw)]));
    this.note(name, 0x808, method, when, crc, packed, raw, start);
  }
  private note(name: Buffer, flags: number, method: number, when: number, crc: number, packed: number, raw: number, start: number) {
    const wide = [raw, packed, start].filter((n) => n >= BIG);
    const extra = wide.length ? Buffer.concat([u16(1), u16(wide.length * 8), ...wide.map(u64)]) : Buffer.alloc(0);
    const cap = (n: number) => u32(Math.min(n, BIG));
    this.index.push(Buffer.concat([u32(0x02014b50), u16(45), u16(wide.length ? 45 : 20), u16(flags), u16(method), dosTime(when), u32(crc), cap(packed), cap(raw), u16(name.length), u16(extra.length), u16(0), u16(0), u16(0), u32(0), cap(start), name, extra]));
    this.count++;
  }
  async end() {
    const start = this.at;
    for (let i = 0; i < this.index.length; i += 500) await this.put(Buffer.concat(this.index.slice(i, i + 500)));
    const size = this.at - start;
    if (this.count >= MANY || start >= BIG || size >= BIG) {
      const at = this.at;
      await this.put(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(this.count), u64(this.count), u64(size), u64(start)]));
      await this.put(Buffer.concat([u32(0x07064b50), u32(0), u64(at), u32(1)]));
    }
    const n = u16(Math.min(this.count, MANY));
    await this.put(Buffer.concat([u32(0x06054b50), u16(0), u16(0), n, n, u32(Math.min(size, BIG)), u32(Math.min(start, BIG)), u16(0)]));
  }
}

export interface Entry { name: string; size: number; packed: number; method: number; at: number }

/** Opens a zip on disk. Only its list of contents is read; each file is unpacked when asked for. */
export class ZipReader {
  private fd: number;
  readonly entries: Entry[] = [];
  constructor(path: string) {
    this.fd = openSync(path, 'r');
    try { this.list(); } catch (e) { this.close(); throw e; }
  }
  private read(at: number, length: number): Buffer {
    const b = Buffer.alloc(length);
    let n = 0;
    while (n < length) { const k = readSync(this.fd, b, n, length - n, at + n); if (!k) throw new Error('The zip ends too early'); n += k; }
    return b;
  }
  private list() {
    const { size } = fstatSync(this.fd);
    if (size < 22) throw new Error('Not a zip');
    const tail = this.read(Math.max(0, size - 66_000), Math.min(size, 66_000));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) throw new Error('Not a zip');
    let count = tail.readUInt16LE(end + 10);
    let length = tail.readUInt32LE(end + 12);
    let start = tail.readUInt32LE(end + 16);
    if (end >= 20 && tail.readUInt32LE(end - 20) === 0x07064b50) {
      const z = this.read(Number(tail.readBigUInt64LE(end - 12)), 56);
      if (z.readUInt32LE(0) !== 0x06064b50) throw new Error('Not a zip');
      [count, length, start] = [Number(z.readBigUInt64LE(32)), Number(z.readBigUInt64LE(40)), Number(z.readBigUInt64LE(48))];
    }
    if (start + length > size || length > 200_000_000) throw new Error('Not a zip');
    const dir = this.read(start, length);
    for (let i = 0, at = 0; i < count; i++) {
      if (at + 46 > dir.length || dir.readUInt32LE(at) !== 0x02014b50) throw new Error('Not a zip');
      const flags = dir.readUInt16LE(at + 8);
      const [nameLength, extraLength, noteLength] = [dir.readUInt16LE(at + 28), dir.readUInt16LE(at + 30), dir.readUInt16LE(at + 32)];
      const raw = dir.subarray(at + 46, at + 46 + nameLength);
      const e: Entry = { name: name(raw, !!(flags & 0x800)), method: dir.readUInt16LE(at + 10), packed: dir.readUInt32LE(at + 20), size: dir.readUInt32LE(at + 24), at: dir.readUInt32LE(at + 42) };
      const extra = dir.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
      for (let x = 0; x + 4 <= extra.length; x += 4 + extra.readUInt16LE(x + 2)) {
        if (extra.readUInt16LE(x) !== 1) continue;
        let y = x + 4;
        const next = () => { const v = Number(extra.readBigUInt64LE(y)); y += 8; return v; };
        if (e.size === BIG) e.size = next();
        if (e.packed === BIG) e.packed = next();
        if (e.at === BIG) e.at = next();
      }
      if (flags & 1) throw new Error('The zip has a password');
      if (!e.name.endsWith('/')) this.entries.push(e);
      at += 46 + nameLength + extraLength + noteLength;
    }
  }
  /** Unpacks one file. It never grows past the size the zip promised, so a small zip cannot fill the memory. */
  data(e: Entry): Buffer {
    const head = this.read(e.at, 30);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('Not a zip');
    const body = this.read(e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
    if (e.method === 0) return body;
    if (e.method !== 8) throw new Error('The zip is packed in a way we cannot read');
    return e.size ? inflateRawSync(body, { maxOutputLength: e.size }) : Buffer.alloc(0);
  }
  close() { closeSync(this.fd); }
}

const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
/** Many tools write UTF-8 names without saying so. Older ones use the letters of the first PCs. */
function name(raw: Buffer, utf8: boolean): string {
  try { return new TextDecoder('utf-8', { fatal: !utf8 }).decode(raw); } catch { return [...raw].map((b) => (b < 128 ? String.fromCharCode(b) : CP437[b - 128]!)).join(''); }
}
