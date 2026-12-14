import type { PdfPixelStorage } from "../ast.js";

// Private, ephemeral capture format. Tags cannot collide with PDF dictionary keys.
const enum Tag {
  Null,
  False,
  True,
  Number,
  String,
  Bytes,
  Storage,
  Array,
  Object,
  End,
  Zero,
  One,
  Integer,
  // A single UTF-16 code unit, including unpaired surrogates.
  Character,
  // Short geometry/metadata arrays encode their length in the tag.
  SmallArray = 16,
  KnownString = 32,
  // The upper half of the tag byte holds nonnegative integers directly.
  SmallInteger = 128
}

// Frequent capture strings have single-byte tags. The table is fixed and bounded;
// arbitrary PDF strings still use the lossless UTF-16 encoding below. Captures
// are private to one invocation, so this is not a persisted file format.
const strings = [
  "kind", "value", "storage", "position", "count", "height", "length",
  "r", "g", "b", "segments", "storedSegments", "strokeColor", "fillColor",
  "strokeAlpha", "fillAlpha", "strokeWidth", "strokeMatrix", "fillRule", "bounds",
  "fontName", "fontSize", "mcid", "storedClipPaths", "clipRect", "outline",
  "textShow", "charCode", "unicode", "bbox", "baselineY", "advanceWidth", "matrix", "color",
  "pushed", "hidden", "savedState", "ctm", "initialCtm", "lineCap", "lineJoin", "miterLimit",
  "charSpace", "wordSpace", "horizScale", "leading", "rise", "textRenderMode",
  "fillColorSpaceName", "strokeColorSpaceName", "key", "rawBytes", "decoded", "span",
  "start", "end", "objectNumber", "generationNumber", "isInteger", "raw", "items",
  "storedItems", "deferred", "resourceScope", "glyph", "path", "stored-path",
  "stored-clips", "nonzero", "glyphOutline"
];
const stringTags = new Map(strings.map((value, index) => [value, index + Tag.KnownString]));

/** Encode a page-sized record without suspended container iterators. The byte
 * budget and depth bound keep this synchronous; larger/deeper values use the
 * streaming traversal below. Both paths use the same private wire format. */
function encodeSmall(value: unknown, storage: PdfPixelStorage, bytes: Uint8Array, view: DataView): number {
  // Reserve the record header in the same scratch used for its payload.
  let used = 16, work = 0;
  function visit(value: unknown, depth: number, key = ""): boolean {
    if (++work > 4096 || depth > 32 || used + 9 > bytes.length) return false;
    if (key === "storage") {
      if (value !== storage) throw new TypeError("Captured resources must share caller backing");
      bytes[used++] = Tag.Storage;
    } else if (value == null || typeof value === "function" || typeof value === "symbol") bytes[used++] = Tag.Null;
    else if (typeof value === "boolean") bytes[used++] = value ? Tag.True : Tag.False;
    else if (typeof value === "number") {
      if (Object.is(value, 0)) bytes[used++] = Tag.Zero;
      else if (value === 1) bytes[used++] = Tag.One;
      else if (Number.isInteger(value) && value >= 2 && value < 128) bytes[used++] = Tag.SmallInteger + value;
      else if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 && !Object.is(value, -0)) {
        bytes[used++] = Tag.Integer; view.setInt32(used, value, true); used += 4;
      } else {
        bytes[used++] = Tag.Number; view.setFloat64(used, value, true); used += 8;
      }
    } else if (typeof value === "string") {
      const tag = stringTags.get(value);
      if (tag !== undefined) bytes[used++] = tag;
      else if (value.length === 1) { bytes[used++] = Tag.Character; view.setUint16(used, value.charCodeAt(0), true); used += 2; }
      else {
        if (used + 9 + value.length * 2 > bytes.length) return false;
        bytes[used++] = Tag.String; view.setFloat64(used, value.length, true); used += 8;
        for (let i = 0; i < value.length; i++) { view.setUint16(used, value.charCodeAt(i), true); used += 2; }
      }
    } else if (value instanceof Uint8Array) {
      if (used + 9 + value.length > bytes.length) return false;
      bytes[used++] = Tag.Bytes; view.setFloat64(used, value.length, true); used += 8;
      bytes.set(value, used); used += value.length;
    } else if (typeof value === "object") {
      if (Array.isArray(value)) {
        if (value.length < 16) bytes[used++] = Tag.SmallArray + value.length;
        else { bytes[used++] = Tag.Array; view.setFloat64(used, value.length, true); used += 8; }
        for (let i = 0; i < value.length; i++) if (!visit(value[i], depth + 1)) return false;
      } else {
        bytes[used++] = Tag.Object;
        for (const name in value) {
          if (++work > 4096) return false;
          if (!Object.hasOwn(value, name)) continue;
          const child = (value as Record<string, unknown>)[name];
          if (name !== "storage" && (child === undefined || typeof child === "function" || typeof child === "symbol")) continue;
          const tag = stringTags.get(name);
          if (tag === undefined) {
            if (!visit(name, depth + 1)) return false;
          } else {
            if (++work > 4096 || depth >= 32 || used + 9 > bytes.length) return false;
            bytes[used++] = tag;
          }
          if (!visit(child, depth + 1, name)) return false;
        }
        if (used === bytes.length) return false;
        bytes[used++] = Tag.End;
      }
    } else throw new TypeError("Unsupported capture value");
    return true;
  }
  return visit(value, 0) ? used - 16 : 0;
}

/** Walk containers iteratively and encode directly into one reusable page.
 * Small records are captured once; larger records replay after sizing. */
function* encode(value: unknown, storage: PdfPixelStorage, bytes = new Uint8Array(4096)): Generator<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let used = 0, key = "";
  const ancestors = new WeakSet<object>();
  function* keys(value: object): Generator<string> {
    for (const name in value) if (Object.hasOwn(value, name)) yield name;
  }
  const frames: { value: object; array: boolean; children: Iterator<unknown>; key?: string | undefined; pending?: unknown }[] = [];
  try {
    for (;;) {
      if (used + 9 > bytes.length) { yield bytes.subarray(0, used); used = 0; }
      const stringTag = typeof value === "string" ? stringTags.get(value) : undefined;
      if (key === "storage") {
        if (value !== storage) throw new TypeError("Captured resources must share caller backing");
        bytes[used++] = Tag.Storage;
      } else if (value == null || typeof value === "function" || typeof value === "symbol") bytes[used++] = Tag.Null;
      else if (typeof value === "boolean") bytes[used++] = value ? Tag.True : Tag.False;
      else if (typeof value === "number") {
        if (Object.is(value, 0)) bytes[used++] = Tag.Zero;
        else if (value === 1) bytes[used++] = Tag.One;
        else if (Number.isInteger(value) && value >= 2 && value < 128) bytes[used++] = Tag.SmallInteger + value;
        else if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 && !Object.is(value, -0)) {
          bytes[used++] = Tag.Integer;
          view.setInt32(used, value, true); used += 4;
        } else {
          bytes[used++] = Tag.Number;
          view.setFloat64(used, value, true); used += 8;
        }
      } else if (stringTag !== undefined) {
        bytes[used++] = stringTag;
      } else if (typeof value === "string" && value.length === 1) {
        bytes[used++] = Tag.Character; view.setUint16(used, value.charCodeAt(0), true); used += 2;
      } else if (typeof value === "string" || value instanceof Uint8Array) {
        bytes[used++] = typeof value === "string" ? Tag.String : Tag.Bytes;
        view.setFloat64(used, value.length, true); used += 8;
        for (let at = 0; at < value.length;) {
          if (typeof value === "string") {
            if (used + 2 > bytes.length) { yield bytes.subarray(0, used); used = 0; }
            view.setUint16(used, value.charCodeAt(at++), true); used += 2;
          } else {
            if (used === bytes.length) { yield bytes; used = 0; }
            const count = Math.min(bytes.length - used, value.length - at);
            bytes.set(value.subarray(at, at + count), used); at += count; used += count;
          }
        }
      } else if (typeof value === "object") {
        if (ancestors.has(value)) throw new TypeError("Cyclic capture value");
        ancestors.add(value);
        const array = Array.isArray(value);
        if (Array.isArray(value)) {
          if (value.length < 16) bytes[used++] = Tag.SmallArray + value.length;
          else { bytes[used++] = Tag.Array; view.setFloat64(used, value.length, true); used += 8; }
        } else bytes[used++] = Tag.Object;
        frames.push({ value, array, children: Array.isArray(value) ? value[Symbol.iterator]() : keys(value) });
      } else throw new TypeError("Unsupported capture value");
      for (;;) {
        const frame = frames[frames.length - 1];
        if (!frame) { if (used) yield bytes.subarray(0, used); return; }
        if (frame.key !== undefined) {
          value = frame.pending; key = frame.key; frame.key = undefined; frame.pending = undefined; break;
        }
        const step = frame.children.next();
        if (!step.done) {
          if (frame.array) { value = step.value; key = ""; }
          else {
            const name = step.value as string, item = (frame.value as Record<string, unknown>)[name];
            if (name !== "storage" && (item === undefined || typeof item === "function" || typeof item === "symbol")) continue;
            frame.key = name; frame.pending = item; value = name; key = "";
          }
          break;
        }
        if (!frame.array) {
          if (used === bytes.length) { yield bytes; used = 0; }
          bytes[used++] = Tag.End;
        }
        ancestors.delete(frame.value); frames.pop();
      }
    }
  } finally {
    while (frames.length) frames.pop()!.children.return?.();
  }
}

/** Serialize directly to caller backing with fixed-size scratch. The input and
 * decoded value still belong to the caller; neither has a second full text copy.
 * On completion, caller scratch retains the record header for capture indexing. */
export async function writeStoredRecord(
  storage: PdfPixelStorage,
  value: unknown,
  next = -1,
  signal?: AbortSignal,
  first = new Uint8Array(4096)
): Promise<number> {
  signal?.throwIfAborted();
  const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
  let length = encodeSmall(value, storage, first, view), work = 0;
  // Streaming yields reuse their scratch; keep it separate from accumulated bytes.
  if (!length) for (const bytes of encode(value, storage)) {
    // Resolved capability promises alone do not let abort timers run.
    work += bytes.length;
    if (work >= 65536) { await new Promise<void>(resolve => setTimeout(resolve, 0)); work = 0; }
    signal?.throwIfAborted();
    if (16 + length + bytes.length <= first.length) first.set(bytes, 16 + length);
    length += bytes.length;
    if (!Number.isSafeInteger(length + 16)) throw new RangeError("Invalid capture length");
  }
  const position = storage.allocate(16 + length);
  if (
    !Number.isSafeInteger(position) ||
    position < 0 ||
    !Number.isSafeInteger(position + 16 + length)
  )
    throw new RangeError("Invalid capture allocation");
  if (16 + length <= first.length) {
    view.setFloat64(0, next, true);
    view.setFloat64(8, length, true);
    await storage.write(position, first.subarray(0, 16 + length), signal ? { signal } : undefined);
    signal?.throwIfAborted();
    return position;
  }
  const bytes = first;
  view.setFloat64(0, next, true);
  view.setFloat64(8, length, true);
  let used = 16,
    offset = 0;
  work = 0;
  for (const chunk of encode(value, storage)) {
    work += chunk.length;
    if (work >= 65536) { await new Promise<void>(resolve => setTimeout(resolve, 0)); work = 0; }
    signal?.throwIfAborted();
    for (let at = 0; at < chunk.length; ) {
      const count = Math.min(bytes.length - used, chunk.length - at);
      bytes.set(chunk.subarray(at, at + count), used);
      used += count;
      at += count;
      if (used === bytes.length) {
        if (offset + used > 16 + length)
          throw new Error("Capture value changed during serialization");
        await storage.write(position + offset, bytes, signal ? { signal } : undefined);
        signal?.throwIfAborted();
        offset += used;
        used = 0;
      }
    }
  }
  if (offset + used !== 16 + length) throw new Error("Capture value changed during serialization");
  if (used)
    await storage.write(
      position + offset,
      bytes.subarray(0, used),
      signal ? { signal } : undefined
    );
  signal?.throwIfAborted();
  view.setFloat64(0, next, true);
  view.setFloat64(8, length, true);
  return position;
}

/** Decode one resident page without async state or container-frame allocations.
 * As with encodeSmall, nesting is bounded; deeper records use the iterative path. */
function decodeSmall(bytes: Uint8Array, view: DataView, storage: PdfPixelStorage, offset = 0): unknown {
  let value: unknown;
  function take(count: number): number {
    if (count > bytes.length - offset) throw new Error("Invalid capture field length");
    const start = offset;
    offset += count;
    return start;
  }
  function visit(depth: number): boolean {
    if (depth > 32) return false;
    const tag = bytes[take(1)]!;
    if (tag >= Tag.SmallInteger) value = tag - Tag.SmallInteger;
    else if (tag >= Tag.KnownString && tag < Tag.KnownString + strings.length) value = strings[tag - Tag.KnownString];
    else if (tag === Tag.Null) value = null;
    else if (tag === Tag.False) value = false;
    else if (tag === Tag.True) value = true;
    else if (tag === Tag.Storage) value = storage;
    else if (tag === Tag.Zero) value = 0;
    else if (tag === Tag.One) value = 1;
    else if (tag === Tag.Integer) value = view.getInt32(take(4), true);
    else if (tag === Tag.Number) value = view.getFloat64(take(8), true);
    else if (tag === Tag.Character) value = String.fromCharCode(view.getUint16(take(2), true));
    else if (tag === Tag.Object) {
      const object: Record<string, unknown> = {};
      for (;;) {
        const keyTag = bytes[offset];
        if (keyTag === Tag.End) { offset++; break; }
        if (keyTag === undefined) throw new Error("Invalid capture field length");
        if (keyTag !== Tag.String && keyTag !== Tag.Character && strings[keyTag - Tag.KnownString] === undefined) throw new Error("Invalid capture key");
        let key = strings[keyTag - Tag.KnownString];
        if (key === undefined) {
          if (!visit(depth + 1)) return false;
          key = value as string;
        } else offset++;
        if (!visit(depth + 1)) return false;
        if (key in Object.prototype) Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
        else object[key] = value;
      }
      value = object;
    } else if (tag === Tag.String || tag === Tag.Bytes || tag === Tag.Array || (tag >= Tag.SmallArray && tag < Tag.KnownString)) {
      const size = tag >= Tag.SmallArray ? tag - Tag.SmallArray : view.getFloat64(take(8), true);
      if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length - offset ||
          (tag === Tag.String && size * 2 > bytes.length - offset)) throw new Error("Invalid capture field length");
      if (tag === Tag.Array || (tag >= Tag.SmallArray && tag < Tag.KnownString)) {
        const array = new Array<unknown>(size);
        for (let i = 0; i < size; i++) {
          if (!visit(depth + 1)) return false;
          array[i] = value;
        }
        value = array;
      } else if (tag === Tag.Bytes) {
        const start = take(size);
        value = new Uint8Array(bytes.subarray(start, offset));
      } else {
        let text = "";
        for (let i = 0; i < size; i++) text += String.fromCharCode(view.getUint16(take(2), true));
        value = text;
      }
    } else throw new Error("Invalid capture tag");
    return true;
  }
  if (!visit(0)) return undefined;
  if (offset !== bytes.length) throw new Error("Trailing capture bytes");
  return value;
}

/** Match a resident record without materializing skipped strings or containers.
 * The same page/depth bounds as small decoding keep the scan synchronous. */
function matchSmall(bytes: Uint8Array, view: DataView, path: readonly string[], expected: string): boolean | undefined {
  let offset = 0;
  function take(count: number): number {
    if (count > bytes.length - offset) throw new Error("Invalid capture field length");
    const at = offset; offset += count; return at;
  }
  function size(tag: number): number {
    const length = view.getFloat64(take(8), true);
    if (!Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset ||
      (tag === Tag.String && length * 2 > bytes.length - offset)) throw new Error("Invalid capture field length");
    return length;
  }
  function stringEquals(tag: number, expected: string | undefined): boolean {
    if (tag === Tag.Character) {
      const code = view.getUint16(take(2), true);
      return expected?.length === 1 && code === expected.charCodeAt(0);
    }
    if (tag !== Tag.String) {
      if (tag < Tag.KnownString || tag >= Tag.KnownString + strings.length) throw new Error("Invalid capture key");
      return strings[tag - Tag.KnownString] === expected;
    }
    const length = size(tag), at = take(length * 2);
    if (length !== expected?.length) return false;
    for (let i = 0; i < length; i++) if (view.getUint16(at + i * 2, true) !== expected.charCodeAt(i)) return false;
    return true;
  }
  function visit(depth: number, selected: number): boolean | undefined {
    if (depth > 32) return undefined;
    const tag = bytes[take(1)]!;
    if (tag >= Tag.SmallInteger) return false;
    if (tag === Tag.Character || tag === Tag.String || (tag >= Tag.KnownString && tag < Tag.KnownString + strings.length))
      return stringEquals(tag, selected === path.length ? expected : undefined);
    if (tag === Tag.Object) {
      let matched = false;
      for (;;) {
        const field = bytes[take(1)]!;
        if (field === Tag.End) return matched;
        const key = stringEquals(field, selected >= 0 ? path[selected] : undefined);
        const child = visit(depth + 1, key ? selected + 1 : -1);
        if (child === undefined) return undefined;
        if (key) matched = child;
      }
    }
    if (tag === Tag.Array || (tag >= Tag.SmallArray && tag < Tag.KnownString)) {
      const count = tag >= Tag.SmallArray ? tag - Tag.SmallArray : size(tag);
      if (count > bytes.length - offset) throw new Error("Invalid capture field length");
      for (let i = 0; i < count; i++) if (visit(depth + 1, -1) === undefined) return undefined;
    } else if (tag === Tag.Bytes) take(size(tag));
    else if (tag === Tag.Number || tag === Tag.Integer) take(tag === Tag.Number ? 8 : 4);
    else if (tag !== Tag.Null && tag !== Tag.False && tag !== Tag.True && tag !== Tag.Storage && tag !== Tag.Zero && tag !== Tag.One)
      throw new Error("Invalid capture tag");
    return false;
  }
  const matched = visit(0, 0);
  if (matched !== undefined && offset !== bytes.length) throw new Error("Trailing capture bytes");
  return matched;
}

class RecordReader {
  private bytes: Uint8Array = new Uint8Array();
  private view!: DataView;
  private offset = 0;
  private loaded = 0;
  private work = 0;
  constructor(
    private readonly storage: PdfPixelStorage,
    private readonly position: number,
    private readonly length: number,
    private readonly signal?: AbortSignal
  ) {}
  get remaining(): number {
    return this.length - this.loaded + this.bytes.length - this.offset;
  }
  private byte(): number | Promise<number> {
    if (this.work < 65536 && this.offset < this.bytes.length) {
      this.work++; return this.bytes[this.offset++]!;
    }
    return this.refill(1).then(bytes => bytes[0]!);
  }
  private number(): number | Promise<number> {
    if (this.work < 65536 && this.offset + 8 <= this.bytes.length) {
      const value = this.view.getFloat64(this.offset, true);
      this.offset += 8; this.work += 8; return value;
    }
    return this.refill(8).then(bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true));
  }
  take(length: number): Uint8Array | Promise<Uint8Array> {
    this.signal?.throwIfAborted();
    if (!Number.isSafeInteger(length) || length < 0 || length > 4096 || length > this.remaining)
      throw new Error("Invalid capture field length");
    if (this.work < 65536 && this.offset + length <= this.bytes.length) {
      this.work += length;
      const result = this.bytes.subarray(this.offset, this.offset + length);
      this.offset += length;
      return result;
    }
    return this.refill(length);
  }
  private async refill(length: number): Promise<Uint8Array> {
    if (this.work >= 65536) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.work = 0;
    }
    this.signal?.throwIfAborted();
    if (!Number.isSafeInteger(length) || length < 0 || length > 4096 || length > this.remaining)
      throw new Error("Invalid capture field length");
    this.work += length;
    if (this.offset + length <= this.bytes.length) {
      const result = this.bytes.subarray(this.offset, this.offset + length);
      this.offset += length;
      return result;
    }
    const result = new Uint8Array(length);
    for (let at = 0; at < length; ) {
      if (this.offset === this.bytes.length) {
        const count = Math.min(4096, this.length - this.loaded);
        const bytes = await this.storage.read(
          this.position + this.loaded,
          count,
          this.signal ? { signal: this.signal } : undefined
        );
        this.signal?.throwIfAborted();
        if (bytes.length !== count) throw new Error("Incomplete capture record");
        this.bytes = bytes.slice();
        this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
        this.loaded += count;
        this.offset = 0;
      }
      const count = Math.min(length - at, this.bytes.length - this.offset);
      result.set(this.bytes.subarray(this.offset, this.offset + count), at);
      this.offset += count;
      at += count;
    }
    return result;
  }
  private async size(tag: number): Promise<number> {
    const bytes = await this.take(8);
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true);
    if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining ||
        (tag === Tag.String && size * 2 > this.remaining)) throw new Error("Invalid capture field length");
    return size;
  }
  private async discard(length: number): Promise<void> {
    while (length) { const count = Math.min(length, 4096); await this.take(count); length -= count; }
  }
  private async stringEquals(expected: string, tag: Tag.String | Tag.Character): Promise<boolean> {
    const length = tag === Tag.Character ? 1 : await this.size(Tag.String);
    let equal = length === expected.length;
    for (let at = 0; at < length; at += 2048) {
      const bytes = await this.take(Math.min(2048, length - at) * 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (equal) for (let i = 0; i < bytes.length / 2; i++) {
        if (view.getUint16(i * 2, true) !== expected.charCodeAt(at + i)) { equal = false; break; }
      }
    }
    return equal;
  }

  /** Skip without constructing arrays, strings or byte payloads. Only 32
   * container counters stay resident; deeper counters use caller backing. */
  private async skip(tag?: number): Promise<void> {
    const frames: number[] = [];
    const spilled = new StoredMetadataStack<number>(this.storage, this.signal);
    let remaining = 1;
    for (;;) {
      if (remaining === 0) {
        const parent = frames.pop() ?? await spilled.pop();
        if (parent === undefined) return;
        remaining = parent;
        continue;
      }
      if (remaining === -1) {
        const field = (await this.take(1))[0];
        if (field === Tag.End) { remaining = 0; continue; }
        if (field === Tag.Character) await this.take(2);
        else if (field === Tag.String) await this.discard((await this.size(Tag.String)) * 2);
        else if (strings[field! - Tag.KnownString] === undefined) throw new Error("Invalid capture key");
      } else remaining--;
      const current = tag ?? (await this.take(1))[0];
      tag = undefined;
      if (current === Tag.Object || current === Tag.Array || (current! >= Tag.SmallArray && current! < Tag.KnownString)) {
        const children = current === Tag.Object ? -1 : current! >= Tag.SmallArray ? current! - Tag.SmallArray : await this.size(Tag.Array);
        if (children > this.remaining) throw new Error("Invalid capture field length");
        if (frames.length === 32) await spilled.push(frames.shift()!);
        frames.push(remaining);
        remaining = children;
      } else if (current === Tag.String || current === Tag.Bytes) {
        await this.discard((await this.size(current)) * (current === Tag.String ? 2 : 1));
      } else if (current === Tag.Character) await this.take(2);
      else if (current === Tag.Number || current === Tag.Integer) await this.take(current === Tag.Number ? 8 : 4);
      else if (!(current! >= Tag.SmallInteger) && current !== Tag.Null && current !== Tag.False && current !== Tag.True && current !== Tag.Storage && current !== Tag.Zero && current !== Tag.One && strings[current! - Tag.KnownString] === undefined) {
        throw new Error("Invalid capture tag");
      }
    }
  }

  async matches(path: readonly string[], expected: string, depth = 0): Promise<boolean> {
    if (depth === 0 && this.length <= 4096) {
      this.signal?.throwIfAborted();
      const bytes = await this.storage.read(this.position, this.length, this.signal ? { signal: this.signal } : undefined);
      this.signal?.throwIfAborted();
      if (bytes.length !== this.length) throw new Error("Incomplete capture record");
      // Matching is synchronous and retains no borrowed bytes. Only the deeper
      // iterative fallback needs an owned page across its suspensions.
      const matched = matchSmall(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), path, expected);
      this.loaded = this.length;
      if (matched !== undefined) return matched;
      this.bytes = bytes.slice();
      this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    }
    const tag = (await this.take(1))[0];
    if (depth === path.length && (tag === Tag.String || tag === Tag.Character)) return this.stringEquals(expected, tag);
    if (depth === path.length && strings[tag! - Tag.KnownString] !== undefined) return strings[tag! - Tag.KnownString] === expected;
    if (depth === path.length || tag !== Tag.Object) { await this.skip(tag); return false; }
    let matched = false;
    for (;;) {
      const field = (await this.take(1))[0];
      if (field === Tag.End) return matched;
      if (field !== Tag.String && field !== Tag.Character && strings[field! - Tag.KnownString] === undefined) throw new Error("Invalid capture key");
      if (field === Tag.String || field === Tag.Character ? await this.stringEquals(path[depth]!, field) : strings[field! - Tag.KnownString] === path[depth]) matched = await this.matches(path, expected, depth + 1);
      else await this.skip();
    }
  }

  async value(): Promise<unknown> {
    if (this.length <= 4096) {
      this.signal?.throwIfAborted();
      const bytes = await this.storage.read(this.position, this.length, this.signal ? { signal: this.signal } : undefined);
      this.signal?.throwIfAborted();
      if (bytes.length !== this.length) throw new Error("Incomplete capture record");
      // Bounded decoding finishes before another suspension and owns its output.
      // Only the iterative fallback needs to retain an owned encoded page.
      const value = decodeSmall(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), this.storage);
      this.loaded = this.length;
      if (value !== undefined) return value;
      this.bytes = bytes.slice();
      this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    }
    return this.largeValue();
  }

  private async largeValue(): Promise<unknown> {
    // Parse resident fields synchronously. Only page refills and cancellation
    // checkpoints suspend; nesting uses frames rather than recursive promises.
    const frames: { value: unknown[] | Record<string, unknown>; remaining: number; key: string | undefined }[] = [];
    let value: unknown;
    for (;;) {
      let parent = frames[frames.length - 1];
      const tagField = this.byte();
      const tag = typeof tagField === "number" ? tagField : await tagField;
      let field: Uint8Array | Promise<Uint8Array>;
      if (tag === Tag.End && parent && parent.remaining === -1 && parent.key === undefined) {
        value = frames.pop()!.value;
      } else {
        if (parent?.remaining === -1 && parent.key === undefined && tag !== Tag.String && tag !== Tag.Character && strings[tag - Tag.KnownString] === undefined)
          throw new Error("Invalid capture key");
        if (tag >= Tag.SmallInteger) value = tag - Tag.SmallInteger;
        else if (tag >= Tag.KnownString && tag < Tag.KnownString + strings.length) value = strings[tag - Tag.KnownString];
        else if (tag === Tag.Null) value = null;
        else if (tag === Tag.False) value = false;
        else if (tag === Tag.True) value = true;
        else if (tag === Tag.Storage) value = this.storage;
        else if (tag === Tag.Zero) value = 0;
        else if (tag === Tag.One) value = 1;
        else if (tag === Tag.Character) {
          field = this.take(2);
          const bytes = field instanceof Uint8Array ? field : await field;
          value = String.fromCharCode(bytes[0]! | bytes[1]! << 8);
        } else if (tag === Tag.Integer) {
          if (this.work < 65536 && this.offset + 4 <= this.bytes.length) {
            value = this.view.getInt32(this.offset, true); this.offset += 4; this.work += 4;
          } else {
            const bytes = await this.refill(4);
            value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, true);
          }
        } else if (tag === Tag.Object) {
          frames.push({ value: {}, remaining: -1, key: undefined });
          continue;
        } else {
          if (tag !== Tag.Number && tag !== Tag.String && tag !== Tag.Bytes && tag !== Tag.Array && !(tag >= Tag.SmallArray && tag < Tag.KnownString))
            throw new Error("Invalid capture tag");
          const sizeField = tag >= Tag.SmallArray ? tag - Tag.SmallArray : this.number();
          const size = typeof sizeField === "number" ? sizeField : await sizeField;
          if (tag === Tag.Number) value = size;
          else {
            if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining ||
                (tag === Tag.String && size * 2 > this.remaining)) throw new Error("Invalid capture field length");
            if (tag === Tag.Array || (tag >= Tag.SmallArray && tag < Tag.KnownString)) {
              value = [];
              if (size) { frames.push({ value: value as unknown[], remaining: size, key: undefined }); continue; }
            } else if (tag === Tag.Bytes) {
              const data = new Uint8Array(size);
              for (let offset = 0; offset < size; offset += 4096) {
                field = this.take(Math.min(4096, size - offset));
                data.set(field instanceof Uint8Array ? field : await field, offset);
              }
              value = data;
            } else {
              let text = "";
              if (this.offset + size * 2 <= this.bytes.length && this.work + size * 2 < 65536) {
                const end = this.offset + size * 2;
                while (this.offset < end) { text += String.fromCharCode(this.view.getUint16(this.offset, true)); this.offset += 2; }
                this.work += size * 2;
              } else for (let offset = 0; offset < size; offset += 2048) {
                field = this.take(Math.min(2048, size - offset) * 2);
                const bytes = field instanceof Uint8Array ? field : await field;
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                for (let at = 0; at < bytes.length; at += 2) text += String.fromCharCode(view.getUint16(at, true));
              }
              value = text;
            }
          }
        }
      }
      for (;;) {
        parent = frames[frames.length - 1];
        if (!parent) return value;
        if (parent.remaining === -1) {
          if (parent.key === undefined) parent.key = value as string;
          else {
            if (parent.key in Object.prototype) Object.defineProperty(parent.value, parent.key, { value, enumerable: true, writable: true, configurable: true });
            else (parent.value as Record<string, unknown>)[parent.key] = value;
            parent.key = undefined;
          }
          break;
        }
        (parent.value as unknown[]).push(value);
        if (--parent.remaining) break;
        value = frames.pop()!.value;
      }
    }
  }

}

async function openStoredRecord(
  storage: PdfPixelStorage,
  position: number,
  signal?: AbortSignal
): Promise<{ reader: RecordReader; next: number }> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(position) || position < 0)
    throw new RangeError("Invalid capture position");
  const header = await storage.read(position, 16, signal ? { signal } : undefined);
  signal?.throwIfAborted();
  if (header.length !== 16) throw new Error("Incomplete capture header");
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength),
    next = view.getFloat64(0, true),
    length = view.getFloat64(8, true);
  if (!Number.isSafeInteger(length) || length < 1 || !Number.isSafeInteger(position + 16 + length))
    throw new RangeError("Invalid capture length");
  return {reader: new RecordReader(storage, position + 16, length, signal), next};
}

/** Decode one complete bounded record before its borrowed bytes can be reused.
 * Deep values return undefined for the iterative, caller-backed reader. */
export function decodeStoredRecord<T>(storage: PdfPixelStorage, bytes: Uint8Array): {value: T; next: number} | undefined {
  if (bytes.length < 17 || bytes.length > 4096) throw new RangeError("Invalid capture length");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getFloat64(8, true) !== bytes.length - 16) throw new RangeError("Invalid capture length");
  const next = view.getFloat64(0, true);
  const value = decodeSmall(bytes, view, storage, 16);
  if (value !== undefined) return { value: value as T, next };
  return undefined;
}

export async function readStoredRecord<T>(storage: PdfPixelStorage, position: number, signal?: AbortSignal, recordBytes?: number): Promise<{value: T; next: number}> {
  if (recordBytes !== undefined) {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(position) || position < 0) throw new RangeError("Invalid capture position");
    if (!Number.isSafeInteger(recordBytes) || recordBytes < 17 || recordBytes > 4096 || !Number.isSafeInteger(position + recordBytes))
      throw new RangeError("Invalid capture length");
    const bytes = await storage.read(position, recordBytes, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    if (bytes.length !== recordBytes) throw new Error(bytes.length < 16 ? "Incomplete capture header" : "Incomplete capture record");
    // The capture index supplies the bounded size. Decode before suspending again,
    // so even borrowed backing needs no intermediate payload copy or reader.
    const decoded = decodeStoredRecord<T>(storage, bytes);
    if (decoded !== undefined) return decoded;
    // Unusually deep records retain the existing iterative decoder and ownership.
  }
  const {reader, next} = await openStoredRecord(storage, position, signal);
  const value = (await reader.value()) as T;
  if (reader.remaining) throw new Error("Trailing capture bytes");
  signal?.throwIfAborted();
  return { value, next };
}

/** Compare one string property without decoding the rest of a record.
 * Paths are caller-defined; input-controlled nesting is skipped with bounded scratch. */
export async function storedRecordMatches(storage: PdfPixelStorage, position: number, path: readonly string[], expected: string, signal?: AbortSignal): Promise<{matched: boolean; next: number}> {
  const {reader, next} = await openStoredRecord(storage, position, signal);
  const matched = await reader.matches(path, expected);
  if (reader.remaining) throw new Error("Trailing capture bytes");
  signal?.throwIfAborted();
  return {matched, next};
}

/** Persistent linked frames; only the frame currently being read is resident. */
export class StoredMetadataStack<T> {
  private head = -1;
  private count = 0;
  constructor(
    private readonly storage: PdfPixelStorage,
    private readonly signal?: AbortSignal
  ) {}
  get length(): number {
    return this.count;
  }
  async push(value: T): Promise<void> {
    const position = await writeStoredRecord(this.storage, value, this.head, this.signal);
    this.head = position;
    this.count++;
  }
  async pop(): Promise<T | undefined> {
    this.signal?.throwIfAborted();
    if (!this.count) return undefined;
    const record = await readStoredRecord<T>(this.storage, this.head, this.signal);
    this.head = record.next;
    this.count--;
    return record.value;
  }
}

/** Traverse one caller-backed array element at a time. */
export async function* readStoredItems<T>(items: import("../ast.js").PdfStoredItems, signal?: AbortSignal): AsyncGenerator<T, void> {
  if (!Number.isSafeInteger(items.length) || items.length < 0) throw new RangeError("Invalid stored array length");
  let position = items.position;
  for (let i = 0; i < items.length; i++) {
    if (i && i % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    const record = await readStoredRecord<T>(items.storage, position, signal);
    yield record.value;
    position = record.next;
  }
  if (position !== -1) throw new Error("Invalid stored array terminator");
}

/** Append one persistent record and link the preceding record only after writing. */
export async function appendStoredRecord(storage: PdfPixelStorage, value: unknown, previous: number, signal?: AbortSignal): Promise<number> {
  const position = await writeStoredRecord(storage, value, -1, signal);
  if (previous !== -1) {
    const next = new Uint8Array(8);
    new DataView(next.buffer).setFloat64(0, position, true);
    await storage.write(previous, next, signal ? {signal} : undefined);
    signal?.throwIfAborted();
  }
  return position;
}
