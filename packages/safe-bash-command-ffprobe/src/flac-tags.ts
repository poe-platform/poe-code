import { ProbeTextDecoder } from "./string-validation.js";
import { IntegerTable, PagedStorage, type PagedStorageContext } from "@poe-code/safe-fs/storage";
import { flacFormatTagName, normalizeVorbisCommentKey, type AudioProbeSource, type FlacCommentSpan } from "@poe-code/audio-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

/** Arbitrary UTF-16 keys, collision chains and ordered value spans in caller backing. */
export class FlacTags {
  private readonly storage: PagedStorage;
  private readonly keys: IntegerTable;
  private readonly numeric: IntegerTable;
  // Only known conversion targets need collision tracking; values remain paged.
  private readonly aliases = new Map<string, { first: number; position: number; block: number; key: string }>();
  private head = 0;
  private tail = 0;
  private work = 0;
  count = 0;
  requiresMediaProbe = false;
  readonly close: () => Promise<void>;
  constructor(private readonly source: AudioProbeSource, private readonly context: PagedStorageContext, private readonly options: { raw?: boolean; flac?: boolean } = {}) {
    this.storage = new PagedStorage(context);
    this.close = this.storage.close.bind(this.storage);
    this.keys = new IntegerTable(this.storage);
    this.numeric = new IntegerTable(this.storage);
  }
  private async read(offset: number, length: number) {
    this.context.signal.throwIfAborted();
    const bytes = await this.source.read(offset, length);
    this.context.signal.throwIfAborted();
    if (bytes.length !== length) throw new Error("Truncated FLAC comment");
    return bytes;
  }
  private async *decoded(offset: number, length: number, ignoreBOM: boolean, stored = false) {
    const decoder = new ProbeTextDecoder(ignoreBOM);
    let steps = 0;
    for (let at = 0; at < length; at += 16384) {
      yield decoder.decode(await (stored ? this.storage.read(offset + at, Math.min(16384, length - at)) : this.read(offset + at, Math.min(16384, length - at))), { stream: true });
      if (++steps % 256 === 0) await yieldTurn(this.context.signal);
    }
    yield decoder.decode();
  }
  private async record(position: number) {
    const bytes = await this.storage.read(position, 64), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return Array.from({ length: 8 }, (_, i) => view.getFloat64(i * 8, true));
  }
  private async write(position: number, values: number[]) {
    const bytes = new Uint8Array(values.length * 8), view = new DataView(bytes.buffer);
    values.forEach((value, i) => view.setFloat64(i * 8, value, true));
    await this.storage.write(position, bytes);
  }
  private async equal(a: number, b: number, units: number) {
    for (let at = 0; at < units * 2; at += 16384) {
      const size = Math.min(16384, units * 2 - at), left = await this.storage.read(a + at, size), right = await this.storage.read(b + at, size);
      const leftView = new DataView(left.buffer, left.byteOffset, left.length), rightView = new DataView(right.buffer, right.byteOffset, right.length);
      for (let i = 0; i < size; i += 2) {
        const l = leftView.getUint16(i, true), r = rightView.getUint16(i, true);
        if ((l >= 97 && l <= 122 ? l - 32 : l) !== (r >= 97 && r <= 122 ? r - 32 : r)) return false;
      }
    }
    return true;
  }
  private async *keyText(position: number, units: number) {
    let pending = "";
    for (let at = 0; at < units; at += 8192) {
      const bytes = await this.storage.read(position + at * 2, Math.min(8192, units - at) * 2), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      let text = pending; pending = "";
      for (let i = 0; i < bytes.length; i += 2) text += String.fromCharCode(view.getUint16(i, true));
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) { pending = text.slice(-1); text = text.slice(0, -1); }
      if (text) yield text;
    }
    if (pending) yield pending;
  }
  async add(span: FlacCommentSpan) {
    if (++this.work % 256 === 0) await yieldTurn(this.context.signal);
    let split = -1;
    // A short key must not pull a large, possibly unselected value into memory.
    for (let at = 0; at < span.length; at += 64) {
      const bytes = await this.read(span.offset + at, Math.min(64, span.length - at)), found = bytes.indexOf(61);
      if (found >= 0) { split = at + found; break; }
      if ((at / 64 + 1) % 256 === 0) await yieldTurn(this.context.signal);
    }
    if (split <= 0) return;
    let keyPosition = this.storage.allocate(0), units = 0, hash = 2166136261, short = "";
    const appendKey = async (text: string) => {
      for (let at = 0; at < text.length; at += 8192) {
        const part = text.slice(at, at + 8192), bytes = new Uint8Array(part.length * 2), view = new DataView(bytes.buffer);
        for (let i = 0; i < part.length; i++) {
          const code = part.charCodeAt(i); view.setUint16(i * 2, code, true);
          // FFmpeg dictionary lookup folds ASCII while output retains the last spelling.
          hash = Math.imul(hash ^ (code >= 97 && code <= 122 ? code - 32 : code), 16777619) >>> 0;
        }
        await this.storage.append(bytes); units += part.length;
        if (short.length <= 20) short += part.slice(0, 21 - short.length);
      }
    };
    for await (const part of this.decoded(span.offset, split, false)) await appendKey(this.options.raw || this.options.flac ? part : part.toUpperCase());
    if (!units) return;
    const prefix = short.toUpperCase();
    this.requiresMediaProbe ||= prefix.startsWith("CHAPTER") || prefix.startsWith("REPLAYGAIN_") || prefix.startsWith("WAVEFORMATEXTENSIBLE_");
    if (this.options.raw && short === "__proto__" && units === 9) return;
    const converted = units > 12 ? undefined : this.options.flac ? flacFormatTagName(short)
      : this.options.raw && ["discnumber", "disc", "albumartist", "album_artist"].includes(short.toLowerCase()) ? flacFormatTagName(short) : undefined;
    const alias = converted !== undefined && ["album_artist", "track", "disc", "comment"].includes(converted.toLowerCase()) ? converted.toLowerCase() : undefined;
    if (!this.options.raw && !this.options.flac && units <= 12) {
      const normalized = normalizeVorbisCommentKey(short);
      if (normalized !== short) { keyPosition = this.storage.allocate(0); units = 0; hash = 2166136261; short = ""; await appendKey(normalized); }
    }
    const first = await this.keys.get(BigInt(hash));
    let existing = 0, row: number[] | undefined;
    for (let position = Number(first ?? 0n); position;) {
      const candidate = await this.record(position);
      if (candidate[3] === units && await this.equal(candidate[2]!, keyPosition, units)) { existing = position; row = candidate; break; }
      position = candidate[1]!;
    }
    // Records: insertion-next, collision-next, key-offset/units, block, first/last-value, truthy.
    const position = existing || this.storage.allocate(64);
    row ??= [0, Number(first ?? 0n), keyPosition, units, span.block, 0, 0, 0];
    row[2] = keyPosition;
    if (this.options.raw && !existing && units <= 20 && Object.hasOwn(Object.prototype, short)) {
      const literal = new TextEncoder().encode(String(Reflect.get(Object.prototype, short))), offset = await this.storage.append(literal), value = this.storage.allocate(32);
      await this.write(value, [0, offset, literal.length, 2]); row[5] = value; row[6] = value; row[7] = literal.length ? 1 : 0;
    }
    if (alias) {
      const previous = this.aliases.get(alias);
      if (!previous || previous.block !== span.block || !existing || row[4] !== span.block || previous.position === position) {
        this.aliases.set(alias, { first: previous?.first ?? position, position, block: span.block, key: converted! });
      }
    }
    const append = row[4] === span.block && !!row[7], value = this.storage.allocate(32), offset = span.offset + split + 1, length = span.length - split - 1;
    await this.write(value, [0, offset, length, append ? 1 : 0]);
    if (append) await this.write(row[6]!, [value]); else row[5] = value;
    row[4] = span.block; row[6] = value; row[7] = append || length > 0 ? 1 : 0;
    await this.write(position, row);
    if (existing) return;
    await this.keys.set(BigInt(hash), BigInt(position)); this.count++;
    const numeric = units <= 10 ? Number(short) : NaN;
    if (Number.isInteger(numeric) && numeric >= 0 && numeric < 0xffffffff && String(numeric) === short) await this.numeric.set(BigInt(numeric), BigInt(position));
    else {
      if (this.tail) await this.write(this.tail, [position]); else this.head = position;
      this.tail = position;
    }
  }
  private async *valueText(value: number) {
    while (value) {
      const bytes = await this.storage.read(value, 32), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const kind = view.getFloat64(24, true);
      if (kind === 1) yield this.options.raw || this.options.flac ? ";" : "\n";
      yield* this.decoded(view.getFloat64(8, true), view.getFloat64(16, true), true, kind === 2);
      value = view.getFloat64(0, true);
    }
  }
  private async entry(position: number) {
    const row = await this.record(position);
    return { next: row[0]!, key: () => this.keyText(row[2]!, row[3]!), text: () => this.valueText(row[5]!) };
  }
  async *entries() {
    for await (const [, position] of this.numeric.entries()) yield await this.entry(Number(position));
    for (let position = this.head; position;) {
      const entry = await this.entry(position);
      if (this.aliases.size) {
        let key = "";
        // Alias keys fit in one short chunk; never materialize arbitrary comment keys.
        const row = await this.record(position);
        if (row[3]! <= 12) for await (const part of entry.key()) key += part;
        const converted = this.options.flac || ["discnumber", "albumartist"].includes(key.toLowerCase()) ? flacFormatTagName(key) : key;
        const alias = this.aliases.get(converted.toLowerCase());
        if (alias) {
          if (alias.first === position) {
            const winner = await this.entry(alias.position);
            yield { ...winner, key: async function* () { yield alias.key; } };
          }
          position = entry.next;
          continue;
        }
      }
      position = entry.next;
      yield entry;
    }
  }
}
