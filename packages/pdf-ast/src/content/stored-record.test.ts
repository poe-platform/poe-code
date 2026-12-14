import { expect, it, vi } from "vitest";
import type { PdfPixelStorage } from "../ast.js";
import { readStoredItems, readStoredRecord, storedRecordMatches, writeStoredRecord } from "./stored-record.js";

function backing(capacity: number) {
  const data = new Uint8Array(capacity);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) {
      if (end + length > capacity) throw new Error("Expanded capture payload");
      const position = end;
      end += length;
      return position;
    },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return data.slice(position, position + length);
    },
    async write(position, bytes) {
      expect(bytes.length).toBeLessThanOrEqual(4096);
      data.set(bytes, position);
    }
  };
  return storage;
}

it.each([8, 5000])("keeps headers inside offset scratch for %i-byte values", async length => {
  const storage = backing(16384), bytes = new Uint8Array(4128).fill(255);
  const input = new Uint8Array(length).fill(42);
  const position = await writeStoredRecord(storage, input, -1, undefined, bytes.subarray(16, 4112));
  expect(await readStoredRecord(storage, position)).toEqual({ value: input, next: -1 });
  expect(bytes.subarray(0, 16)).toEqual(new Uint8Array(16).fill(255));
  expect(bytes.subarray(4112)).toEqual(new Uint8Array(16).fill(255));
});

it("encodes small records directly into scratch with only the output view", async () => {
  const storage = backing(4096), scratch = new Uint8Array(4096);
  const subarray = vi.spyOn(scratch, "subarray");
  const input = { matrix: [1, 0, 0, 1, 12.5, -7], unicode: "a" };
  const position = await writeStoredRecord(storage, input, -1, undefined, scratch);
  expect((await readStoredRecord(storage, position)).value).toEqual(input);
  expect(subarray).toHaveBeenCalledTimes(1);
  expect(subarray.mock.calls[0]?.[0]).toBe(0);
});

it("captures resident geometry arrays without constructing array iterators", async () => {
  const matrix = [1, 0, -0, 1, 12.5, -7], bounds = [0, 0, 20, 30];
  const input = { matrix, bounds, nested: [matrix, bounds] };
  const storage = backing(4096);
  const iterator = Array.prototype[Symbol.iterator];
  let iterations = 0, position: number;
  Array.prototype[Symbol.iterator] = function () {
    if (this === matrix || this === bounds || this === input.nested) iterations++;
    return iterator.call(this);
  };
  try { position = await writeStoredRecord(storage, input); }
  finally { Array.prototype[Symbol.iterator] = iterator; }
  expect((await readStoredRecord(storage, position)).value).toEqual(input);
  expect(iterations).toBe(0);
});

it.each(Array.from({ length: 17 }, (_, length) => length))("packs short array lengths into their tag (%i)", async length => {
  const input = Array(length).fill(2), encoded: Uint8Array[] = [];
  for (const scratch of [undefined, new Uint8Array(24)]) {
    const storage = backing(4096);
    const position = await writeStoredRecord(storage, input, -1, undefined, scratch);
    expect(await readStoredRecord(storage, position)).toEqual({ value: input, next: -1 });
    const header = await storage.read(position, 16);
    const size = new DataView(header.buffer, header.byteOffset, header.byteLength).getFloat64(8, true);
    expect(size).toBe(length + (length < 16 ? 1 : 9));
    encoded.push(await storage.read(position + 16, size));
  }
  expect(encoded[0]).toEqual(encoded[1]);
});

it.each([0, 40, 5000])("reads and skips short arrays in resident, deep and large records (%i)", async size => {
  const storage = backing(65536);
  let nested: unknown = Array.from({ length: 16 }, (_, length) => Array(length).fill(2));
  if (size === 40) for (let i = 0; i < size; i++) nested = [nested];
  const input = { skipped: Array(size === 5000 ? size : 0).fill(127), nested, kind: "glyph" };
  const position = await writeStoredRecord(storage, input);
  expect((await readStoredRecord(storage, position)).value).toEqual(input);
  expect((await storedRecordMatches(storage, position, ["kind"], "glyph")).matched).toBe(true);
  expect((await storedRecordMatches(storage, position, ["nested"], "glyph")).matched).toBe(false);
});

it.each([false, true])("rejects truncated short arrays before decoding or skipping (large: %s)", async large => {
  for (let length = 1; length < 16; length++) {
    const storage = backing(8192);
    // A large outer array forces the iterative reader and matcher.
    const payload = new Uint8Array(large ? 5010 : 1);
    if (large) {
      payload[0] = 7;
      new DataView(payload.buffer).setFloat64(1, 5001, true);
      payload.fill(128, 9, 5009);
    }
    payload[payload.length - 1] = 16 + length;
    const header = new Uint8Array(16), view = new DataView(header.buffer);
    view.setFloat64(0, -1, true); view.setFloat64(8, payload.length, true);
    const position = storage.allocate(16 + payload.length);
    await storage.write(position, header);
    for (let at = 0; at < payload.length; at += 4096)
      await storage.write(position + 16 + at, payload.subarray(at, at + 4096));
    await expect(readStoredRecord(storage, position)).rejects.toThrow("Invalid capture field length");
    await expect(storedRecordMatches(storage, position, ["kind"], "glyph")).rejects.toThrow("Invalid capture field length");
  }
});

it.each([false, true])("packs byte-sized positive metadata into one tag (streamed: %s)", async streamed => {
  const storage = backing(4096);
  const input = Array.from({ length: 128 }, (_, i) => i);
  const position = await writeStoredRecord(storage, input, -1, undefined,
    streamed ? new Uint8Array(32) : undefined);
  expect(await readStoredRecord(storage, position)).toEqual({ value: input, next: -1 });
  const header = await storage.read(position, 16);
  expect(new DataView(header.buffer, header.byteOffset, header.byteLength).getFloat64(8, true)).toBe(9 + 128);
});

it.each([0, 40, 5000])("reads and matches compact integers across resident, deep and large records (%i)", async size => {
  const storage = backing(65536);
  let nested: unknown = [2, 127, 128, 255, -0, -1, 2.5];
  if (size === 40) for (let i = 0; i < size; i++) nested = [nested];
  const input = { skipped: Array(size === 5000 ? size : 0).fill(127), nested, kind: "glyph" };
  const position = await writeStoredRecord(storage, input);
  expect((await readStoredRecord(storage, position)).value).toEqual(input);
  expect((await storedRecordMatches(storage, position, ["kind"], "glyph")).matched).toBe(true);
  expect((await storedRecordMatches(storage, position, ["nested"], "127")).matched).toBe(false);
});

it("decodes small borrowed records without copying the encoded page", async () => {
  const data = new Uint8Array(4096);
  const copies = vi.fn();
  const storage: PdfPixelStorage = {
    allocate: () => 0,
    async write(position, bytes) { data.set(bytes, position); },
    async read(position, length) {
      const bytes = data.subarray(position, position + length);
      bytes.slice = (...args) => { copies(); return Uint8Array.prototype.slice.apply(bytes, args); };
      return bytes;
    }
  };
  const input = { kind: "glyph", bytes: new Uint8Array([1, 2, 3]), nested: ["text", 42] };
  await writeStoredRecord(storage, input);
  const record = await readStoredRecord<typeof input>(storage, 0);
  expect(record.value).toEqual(input);
  data.fill(0);
  expect(record.value).toEqual(input);
  expect(copies).not.toHaveBeenCalled();
});

it.each([false, true])("preserves cancellation after a small record body read (truncated: %s)", async truncated => {
  const storage = backing(4096), controller = new AbortController();
  const reason = new Error("cancelled during body read");
  await writeStoredRecord(storage, { value: 42 });
  const read = storage.read;
  storage.read = async (position, length, options) => {
    const bytes = await read(position, length, options);
    if (position === 16) {
      controller.abort(reason);
      return truncated ? bytes.subarray(1) : bytes;
    }
    return bytes;
  };
  await expect(readStoredRecord(storage, 0, controller.signal)).rejects.toBe(reason);
});

it.each(["bytes", "string"])("stores large %s without JSON expansion", async (kind) => {
  const payload =
    kind === "bytes" ? new Uint8Array(65536).fill(255) : "\0\ud800\uffff".repeat(16384);
  const storage = backing(
    (typeof payload === "string" ? payload.length * 2 : payload.length) + 256
  );
  const position = await writeStoredRecord(storage, { payload }, 42);
  expect(await readStoredRecord(storage, position)).toEqual({ value: { payload }, next: 42 });
});

it("preserves numbers, byte ownership, storage authority and ordinary marker-shaped dictionaries", async () => {
  const storage = backing(4096);
  const input = {
    storage,
    bytes: new Uint8Array([0, 128, 255]),
    numbers: [NaN, Infinity, -Infinity, -0],
    dictionary: { $pdfBytes: [1, 2], $pdfNumber: "12" },
    omitted: undefined,
    array: [undefined, null, true, false],
    text: "\ufeffa\ud800\udfff",
    nested: { empty: [] }
  };
  const position = await writeStoredRecord(storage, input);
  const { value } = await readStoredRecord<typeof input>(storage, position);
  expect(value).toEqual({ ...input, array: [null, null, true, false] });
  expect(value.storage).toBe(storage);
  expect(value.bytes).not.toBe(input.bytes);
  expect(Object.hasOwn(value, "omitted")).toBe(false);
  await expect(writeStoredRecord(storage, { storage: backing(1) })).rejects.toThrow(
    "share caller backing"
  );
});

it("propagates backing failures and cancellation", async () => {
  const storage = backing(32768),
    controller = new AbortController();
  const failure = new Error("backend offline");
  await expect(
    writeStoredRecord(
      {
        ...storage,
        write: async () => {
          throw failure;
        }
      },
      1
    )
  ).rejects.toBe(failure);
  const position = await writeStoredRecord(storage, "a".repeat(8192));
  await expect(
    readStoredRecord(
      {
        ...storage,
        read: async () => {
          throw failure;
        }
      },
      position
    )
  ).rejects.toBe(failure);
  const read = storage.read;
  storage.read = async (...args) => {
    const bytes = await read(...args);
    controller.abort(failure);
    return bytes;
  };
  await expect(readStoredRecord(storage, position, controller.signal)).rejects.toBe(failure);
});

it("round trips own prototype-named keys without changing the decoded prototype", async () => {
  const storage = backing(1024),
    input = Object.create(null) as Record<string, unknown>;
  input.__proto__ = { ordinary: true };
  Object.defineProperty(input, "constructor", { value: "ordinary", enumerable: true });
  const position = await writeStoredRecord(storage, input);
  const { value } = await readStoredRecord<Record<string, unknown>>(storage, position);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.hasOwn(value, "__proto__")).toBe(true);
  expect(value.__proto__).toEqual({ ordinary: true });
  expect(value.constructor).toBe("ordinary");
});

it("rejects cycles and truncated backing records", async () => {
  const storage = backing(1024),
    cycle: unknown[] = [];
  cycle.push(cycle);
  await expect(writeStoredRecord(storage, cycle)).rejects.toThrow("Cyclic");
  const position = await writeStoredRecord(storage, { data: new Uint8Array([1, 2, 3]) });
  const read = storage.read;
  storage.read = async (...args) => (await read(...args)).subarray(1);
  await expect(readStoredRecord(storage, position)).rejects.toThrow("Incomplete capture header");
});

it.each([-1, NaN, 0.5])("rejects an invalid array element count before reading: %s", async length => {
  const storage: PdfPixelStorage = { allocate() { throw new Error("unexpected allocation"); }, async read() { throw new Error("unexpected read"); }, async write() { throw new Error("unexpected write"); } };
  await expect(readStoredItems({ storage, position: -1, length }).next()).rejects.toThrow("Invalid stored array length");
});


it.each(["measure", "write", "read", "items", "match"])("allows timer cancellation during stored record %s", async (operation) => {
  const storage = backing(2 * 1024 * 1024);
  const payload = new Uint8Array(1024 * 1024);
  const position = operation === "read" || operation === "match" ? await writeStoredRecord(storage, payload) : -1;
  let head = -1;
  if (operation === "items") {
    for (let i = 0; i < 8192; i++) head = await writeStoredRecord(storage, i, head);
  }
  const controller = new AbortController(), failure = new Error("timer cancellation");
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (operation === "write") {
    const write = storage.write;
    storage.write = async (...args) => {
      timer ??= setTimeout(() => controller.abort(failure), 0);
      await write(...args);
    };
  } else timer = setTimeout(() => controller.abort(failure), 0);
  try {
    const work = operation === "write" || operation === "measure" ? writeStoredRecord(storage, payload, -1, controller.signal)
      : operation === "read" ? readStoredRecord(storage, position, controller.signal)
      : operation === "match" ? storedRecordMatches(storage, position, ["absent"], "unused", controller.signal)
      : (async () => {
        for await (const value of readStoredItems({ storage, position: head, length: 8192 }, controller.signal)) void value;
      })();
    await expect(work.then(() => "completed")).rejects.toBe(failure);
  } finally { clearTimeout(timer); }
});


it("round trips deeply nested captures with iterative traversal", async () => {
  const depth = 8192, storage = backing(depth * 32);
  let input: unknown = 42;
  for (let i = 0; i < depth; i++) input = i % 2 ? { child: input } : [input];
  const position = await writeStoredRecord(storage, input);
  let { value } = await readStoredRecord<unknown>(storage, position);
  for (let i = depth - 1; i >= 0; i--) value = i % 2
    ? (value as { child: unknown }).child : (value as unknown[])[0];
  expect(value).toBe(42);
});


it("allows shared children while rejecting back-edges during iterative capture", async () => {
  const storage = backing(4096), child = { bytes: new Uint8Array([1, 2, 3]) };
  const value = { first: child, second: [child, child] };
  const position = await writeStoredRecord(storage, value);
  expect((await readStoredRecord(storage, position)).value).toEqual(value);
  const cycle: unknown[] = [child]; cycle.push({ parent: cycle });
  await expect(writeStoredRecord(storage, cycle)).rejects.toThrow("Cyclic capture value");
  const after = await writeStoredRecord(storage, child);
  expect((await readStoredRecord(storage, after)).value).toEqual(child);
});

it("compares selected record strings while skipping deep and wide values with bounded scratch", async () => {
  const storage = backing(512 * 1024);
  let deep: unknown = {bytes: new Uint8Array(8192), text: "ignored".repeat(2048)};
  for (let i = 0; i < 1024; i++) deep = i % 2 ? {child: deep} : [deep, false, null];
  const input = {before: deep, key: {decoded: "selected\ud800"}, after: [NaN, Infinity, {storage}]};
  const position = await writeStoredRecord(storage, input, 123);
  const push = Array.prototype.push;
  Array.prototype.push = function (...values) {
    if (this.length >= 32 && values.some(value => value === 0 || value === -1)) throw new Error("resident skip frames");
    return push.apply(this, values);
  };
  try {
    expect(await storedRecordMatches(storage, position, ["key", "decoded"], "selected\ud800")).toEqual({matched:true,next:123});
    expect(await storedRecordMatches(storage, position, ["key", "decoded"], "missing")).toEqual({matched:false,next:123});
    expect(await storedRecordMatches(storage, position, ["absent"], "missing")).toEqual({matched:false,next:123});
    expect(await storedRecordMatches(storage, position, ["before"], "missing")).toEqual({matched:false,next:123});
  } finally { Array.prototype.push = push; }
});

it("propagates skip-stack backing failures and cancellation before returning a match", async () => {
  const storage = backing(16384);
  let nested: unknown = 1;
  for (let i = 0; i < 64; i++) nested = [nested];
  const position = await writeStoredRecord(storage, {name: "found", nested});
  const failure = new Error("skip backing failed");
  await expect(storedRecordMatches({...storage, async write(){throw failure;}}, position, ["name"], "found")).rejects.toBe(failure);
  const controller = new AbortController();
  const guarded = {...storage, async write(at:number,bytes:Uint8Array) {await storage.write(at,bytes);controller.abort(failure);}};
  await expect(storedRecordMatches(guarded, position, ["name"], "found", controller.signal)).rejects.toBe(failure);
});

it.each(["tag", "key", "size", "trailing"])("validates record %s corruption while decoding and skipping", async kind => {
  const data = new Uint8Array(128);
  const view = new DataView(data.buffer);
  view.setFloat64(0, -1, true);
  let payload: number[];
  if (kind === "tag") payload = [13];
  else if (kind === "key") payload = [8, 3];
  else if (kind === "trailing") payload = [0, 0];
  else {payload = [5, ...new Uint8Array(new Float64Array([Infinity]).buffer)];}
  view.setFloat64(8, payload.length, true);data.set(payload,16);
  const storage: PdfPixelStorage = {allocate(){throw new Error("unexpected allocation");},async write(){throw new Error("unexpected write");},async read(at,length){return data.subarray(at,at+length);}};
  await expect(storedRecordMatches(storage,0,["name"],"unused")).rejects.toThrow(kind === "trailing" ? "Trailing" : "Invalid");
  await expect(readStoredRecord(storage,0)).rejects.toThrow(kind === "trailing" ? "Trailing" : "Invalid");
});

it("captures a small record in one traversal", async () => {
  const storage = backing(4096);
  let visits = 0;
  const input = { get value() { visits++; return { text: "paint", points: [1, 2, 3] }; } };
  const position = await writeStoredRecord(storage, input);
  expect(visits).toBe(1);
  expect((await readStoredRecord(storage, position)).value).toEqual({ value: { text: "paint", points: [1, 2, 3] } });
});

it.each([4040, 4070, 4096, 8192])("round trips fields spanning the first capture buffer (%i bytes)", async length => {
  const storage = backing(length + 512);
  const value = { bytes: new Uint8Array(length).fill(123), after: { text: "\ud800tail", numbers: [1, -0, Infinity] } };
  const position = await writeStoredRecord(storage, value);
  expect((await readStoredRecord(storage, position)).value).toEqual(value);
});

it("decodes dictionary properties without invoking inherited setters", async () => {
  const storage = backing(4096), input = { capturedField: 42 };
  const position = await writeStoredRecord(storage, input);
  Object.defineProperty(Object.prototype, "capturedField", { configurable: true, set() { throw new Error("inherited setter"); } });
  let value: unknown;
  try { value = (await readStoredRecord(storage, position)).value; }
  finally { Reflect.deleteProperty(Object.prototype, "capturedField"); }
  expect(value).toEqual(input);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
});

it("keeps repeated paint metadata below the backing cache budget", async () => {
  const storage = backing(4096);
  const paint = { kind: "glyph", value: { fontName: "Helvetica", fontSize: 12,
    unicode: "a", charCode: 97, bbox: [1, 2, 3, 4], baselineY: 4,
    advanceWidth: 6, matrix: [1, 0, 0, 1, 0, 0], color: { r: 0, g: 0, b: 0 },
    outline: { segments: [], fillColor: { r: 0, g: 0, b: 0 }, fillAlpha: 1,
      storedSegments: { storage, position: 0, count: 12, bounds: [1, 2, 3, 4] } } } };
  for (let i = 0; i < 8; i++) {
    const position = await writeStoredRecord(storage, paint);
    expect((await readStoredRecord(storage, position)).value).toEqual(paint);
    expect((await storedRecordMatches(storage, position, ["value", "unicode"], "a")).matched).toBe(true);
    expect((await storedRecordMatches(storage, position, ["kind"], "glyph")).matched).toBe(true);
  }
});

it("packs integer metadata without rounding fractional or special numbers", async () => {
  const storage = backing(128);
  const values = [0, 1, -1, -2147483648, 2147483647, -2147483649, 2147483648,
    Number.MAX_SAFE_INTEGER, 0.5, -0, NaN, Infinity, -Infinity];
  const position = await writeStoredRecord(storage, values);
  expect((await readStoredRecord(storage, position)).value).toEqual(values);
  expect((await storedRecordMatches(storage, position, ["absent"], "glyph")).matched).toBe(false);
});


it("decodes ordinary capture objects without changing their prototype after construction", async () => {
  const storage = backing(65536), input = Array.from({ length: 64 }, (_, x) => ({ x, fill: { r: 1, g: 0, b: 0 } }));
  const at = await writeStoredRecord(storage, input);
  const change = vi.spyOn(Object, "setPrototypeOf");
  try {
    expect((await readStoredRecord(storage, at)).value).toEqual(input);
    expect(change).not.toHaveBeenCalled();
  } finally { change.mockRestore(); }
});

it("encodes small paint records in one scratch page", async () => {
  const storage = backing(65536), native = Uint8Array; let allocated = 0;
  vi.stubGlobal("Uint8Array", new Proxy(native, { construct(target, args) {
    if (typeof args[0] === "number") allocated += args[0];
    return Reflect.construct(target, args);
  } }));
  try {
    await writeStoredRecord(storage, { kind: "glyph", value: { unicode: "A", matrix: [1, 0, 0, 1, 20, 30] } });
    expect(allocated).toBeLessThanOrEqual(4096);
  } finally { vi.unstubAllGlobals(); }
});

it("does not resume a child iterator twice for every object field", async () => {
  const storage = backing(65536), value = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ["field" + i, i]));
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next; let calls = 0;
  prototype.next = function (...args) { calls++; return next.apply(this, args); };
  let at: number;
  try { at = await writeStoredRecord(storage, value); }
  finally { prototype.next = next; }
  expect((await readStoredRecord(storage, at)).value).toEqual(value);
  expect(calls).toBeLessThan(150);
});

it.each(["stored-path", "stored-clips"])("encodes the actual %s descriptor kind as one bounded tag", async kind => {
  // Header (16), object start/end (2), known key (1), known value (1).
  const storage = backing(20), value = { kind };
  const position = await writeStoredRecord(storage, value);
  expect((await readStoredRecord(storage, position)).value).toEqual(value);
  expect((await storedRecordMatches(storage, position, ["kind"], kind)).matched).toBe(true);
});

it("captures numeric vectors without a generator dispatch per element", async () => {
  const storage = backing(4096), input = Array.from({ length: 128 }, (_, i) => [i, -i, i / 3]);
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let resumes = 0, position: number;
  prototype.next = function (...args) { resumes++; return next.apply(this, args); };
  try { position = await writeStoredRecord(storage, input); }
  finally { prototype.next = next; }
  expect((await readStoredRecord(storage, position!)).value).toEqual(input);
  expect(resumes).toBeLessThan(16);
});

it("captures nested paint metadata without dispatching a generator per property", async () => {
  const storage = backing(4096);
  const input = { kind: "glyph", value: { unicode: "A", charCode: 65, fontName: "Helvetica", fontSize: 12,
    bbox: [20, 30, 28, 42], matrix: [1, 0, 0, 1, 20, 30], color: { r: 0, g: 0, b: 0 },
    outline: { segments: [], fillColor: { r: 0, g: 0, b: 0 }, strokeWidth: 0,
      storedSegments: { kind: "stored-path", storage, position: 123, count: 6, bounds: [0, 0, 1, 1] } } } };
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next; let resumes = 0, at: number;
  prototype.next = function (...args) { resumes++; return next.apply(this, args); };
  try { at = await writeStoredRecord(storage, input); }
  finally { prototype.next = next; }
  expect((await readStoredRecord(storage, at!)).value).toEqual(input);
  expect(resumes).toBeLessThan(8);
});

it("keeps direct and streaming capture bytes identical", async () => {
  const storage = backing(8192);
  const input = { kind: "glyph", value: { unicode: "\ud800A\u0000", fontSize: 12.5, matrix: [1, 0, -0, 1, 20, 30],
    outline: { segments: [], storedSegments: { kind: "stored-path", storage, position: 123, count: 6, bounds: [-Infinity, 0, Infinity, NaN] } },
    bytes: new Uint8Array([0, 1, 255]), omitted: undefined, items: [undefined, null, true, false],
    ...JSON.parse('{"__proto__":{"constructor":"ordinary"}}') as Record<string, unknown> } };
  const direct = await writeStoredRecord(storage, input, 123);
  const streamed = await writeStoredRecord(storage, input, 123, undefined, new Uint8Array(32));
  const header = await storage.read(direct, 16);
  const length = new DataView(header.buffer).getFloat64(8, true) + 16;
  expect(await storage.read(streamed, length)).toEqual(await storage.read(direct, length));
  expect((await readStoredRecord(storage, direct)).value).toEqual({ ...input, value: { ...input.value, items: [null, null, true, false] } });
});

it("falls back from bounded capture recursion without losing fields", async () => {
  const storage = backing(4096);
  let child: unknown = { storage, value: 42 };
  for (let i = 0; i < 40; i++) child = { child };
  const input = { before: [1, 2, 3], child, after: "tail" };
  const position = await writeStoredRecord(storage, input);
  expect((await readStoredRecord(storage, position)).value).toEqual(input);
});


it.each([...Array.from({ length: 21 }, (_, i) => 4060 + i), 4096])(
  "round trips compact arrays at the first capture boundary (%i elements)", async length => {
    const storage = backing(length + 32);
    const value = Array(length).fill(0);
    const position = await writeStoredRecord(storage, value);
    expect((await readStoredRecord(storage, position)).value).toEqual(value);
  }
);


it.each([null, true, 0, 1, -42, -0, 0.5, "glyph", "A", "\ud800", "\ud800tail", new Uint8Array([0, 255]), { value: [false, 1] }])(
  "preserves byte-buffer boundaries before %j", async tail => {
    for (let length = 4038; length <= 4072; length++) {
      const storage = backing(16384);
      // Reads may borrow one page and invalidate it on the next read.
      const read = storage.read, borrowed = new Uint8Array(4096);
      storage.read = async (...args) => {
        borrowed.fill(255);
        const bytes = await read(...args);
        borrowed.set(bytes);
        return borrowed.subarray(0, bytes.length);
      };
      const input = [new Uint8Array(length).fill(123), tail, { storage }];
      const position = await writeStoredRecord(storage, input, 42);
      const decoded = await readStoredRecord<unknown[]>(storage, position);
      expect(decoded).toEqual({ value: input, next: 42 });
      expect((decoded.value[2] as { storage: PdfPixelStorage }).storage).toBe(storage);
      // Force the replay path and compare exact bytes, including the header.
      const streamed = await writeStoredRecord(storage, input, 42, undefined, new Uint8Array(2048));
      const header = await read(position, 16);
      const size = new DataView(header.buffer, header.byteOffset, header.byteLength).getFloat64(8, true) + 16;
      for (let at = 0; at < size; at += 4096) {
        const count = Math.min(4096, size - at);
        expect(await read(position + at, count)).toEqual(await read(streamed + at, count));
      }
    }
  }
);

it("bounds fallback scratch independently of capture size", async () => {
  const storage = backing(131072), input = new Uint8Array(65536), native = Uint8Array;
  const allocations: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(native, { construct(target, args) {
    if (typeof args[0] === "number") allocations.push(args[0]);
    return Reflect.construct(target, args);
  } }));
  let position: number;
  try {
    position = await writeStoredRecord(storage, input);
    expect(Math.max(...allocations)).toBeLessThanOrEqual(4096);
    expect(allocations.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(3 * 4096);
  } finally { vi.unstubAllGlobals(); }
  expect((await readStoredRecord(storage, position!)).value).toEqual(input);
});

it("does not write past a rejected capture quota and can reuse its scratch afterward", async () => {
  const storage = backing(4096), first = new Uint8Array(4096);
  const write = vi.spyOn(storage, "write");
  await expect(writeStoredRecord(storage, new Uint8Array(4096), -1, undefined, first)).rejects.toThrow("Expanded capture payload");
  expect(write).not.toHaveBeenCalled();
  const value = Array(4064).fill(0);
  const position = await writeStoredRecord(storage, value, -1, undefined, first);
  expect((await readStoredRecord(storage, position)).value).toEqual(value);
});


it("decodes bounded numeric vectors without growing arrays or a container stack", async () => {
  const storage = backing(4096);
  const input = Array.from({ length: 128 }, (_, i) => [i, -i, i / 3]);
  const at = await writeStoredRecord(storage, input);
  const push = Array.prototype.push;
  let pushed = 0;
  Array.prototype.push = function (...values) { pushed += values.length; return push.apply(this, values); };
  let actual: unknown;
  try { actual = (await readStoredRecord(storage, at)).value; }
  finally { Array.prototype.push = push; }
  expect(actual).toEqual(input);
  // Encoded lengths size the output arrays before filling their elements.
  expect(pushed).toBe(0);
});


it.each([31, 32, 33, 64])("preserves fields when resident decoding reaches depth %i", async depth => {
  const storage = backing(4096);
  let nested: unknown = { storage, value: "\ud800tail" };
  for (let i = 0; i < depth; i++) nested = i % 2 ? { child: nested } : [nested, -0];
  const input = { before: [NaN, Infinity], nested, after: new Uint8Array([0, 255]) };
  const at = await writeStoredRecord(storage, input, 123);
  expect(await readStoredRecord(storage, at)).toEqual({ value: input, next: 123 });
});

it.each([30, 31, 32, 33])("preserves mixed capture keys at depth %i across bounded and streaming encoding", async depth => {
  const storage = backing(16384);
  let value: unknown = Object.fromEntries([
    ["kind", "glyph"], ["unknown", "\ud800tail"], ["__proto__", { value: -0 }],
    ["constructor", [NaN, Infinity]], ["storage", storage]
  ]);
  for (let i = 0; i < depth; i++) value = { value, after: i };
  const compact = await writeStoredRecord(storage, value, 42);
  const streamed = await writeStoredRecord(storage, value, 42, undefined, new Uint8Array(128));
  const header = await storage.read(compact, 16);
  const length = 16 + new DataView(header.buffer, header.byteOffset, header.byteLength).getFloat64(8, true);
  expect(await storage.read(compact, length)).toEqual(await storage.read(streamed, length));
  expect(await readStoredRecord(storage, compact)).toEqual({ value, next: 42 });
  expect(await readStoredRecord(storage, streamed)).toEqual({ value, next: 42 });
});


it.each([undefined, 24])("packs single UTF-16 code units without length fields (scratch: %s)", async scratch => {
  const storage = backing(65536);
  const input = ["A", "\0", "\ud800", "\udfff", "\uffff", "é"];
  const at = await writeStoredRecord(storage, input, -1, undefined, scratch ? new Uint8Array(scratch) : undefined);
  expect((await readStoredRecord(storage, at)).value).toEqual(input);
  const header = await storage.read(at, 16);
  expect(new DataView(header.buffer, header.byteOffset).getFloat64(8, true)).toBe(1 + input.length * 3);
});

it.each([0, 40, 5000])("matches and skips character keys and values at every capture depth (%i)", async size => {
  const storage = backing(131072);
  let nested: unknown = { A: "\ud800" };
  for (let i = 0; i < (size === 40 ? size : 0); i++) nested = [nested];
  const input = { skipped: Array(size === 5000 ? size : 0).fill({ Q: "Z" }), nested, A: "\ud800" };
  const at = await writeStoredRecord(storage, input);
  expect((await readStoredRecord(storage, at)).value).toEqual(input);
  expect((await storedRecordMatches(storage, at, ["A"], "\ud800")).matched).toBe(true);
  expect((await storedRecordMatches(storage, at, ["A"], "\ufffd")).matched).toBe(false);
});

it.each([false, true])("rejects truncated character fields in values and keys (large: %s)", async large => {
  for (const key of [false, true]) for (const available of [0, 1]) {
    const storage = backing(16384);
    const prefix = large ? 5010 : 0;
    const payload = new Uint8Array(prefix + (key ? 1 : 0) + 1 + available);
    if (large) {
      payload[0] = 7;
      new DataView(payload.buffer).setFloat64(1, 5002, true);
      payload.fill(128, 9, prefix);
    }
    if (key) payload[prefix] = 8;
    payload[prefix + (key ? 1 : 0)] = 13;
    const header = new Uint8Array(16);
    new DataView(header.buffer).setFloat64(8, payload.length, true);
    const at = storage.allocate(16 + payload.length);
    await storage.write(at, header);
    for (let i = 0; i < payload.length; i += 4096)
      await storage.write(at + 16 + i, payload.subarray(i, i + 4096));
    await expect(readStoredRecord(storage, at)).rejects.toThrow("Invalid capture field length");
    await expect(storedRecordMatches(storage, at, ["A"], "Z")).rejects.toThrow("Invalid capture field length");
  }
});

it.each([0, 31, 32, 33, 64])("decodes indexed borrowed records at depth %i without changing their values", async depth => {
  const storage = backing(8192), scratch = new Uint8Array(4096);
  let value: unknown = { data: Uint8Array.of(0, 128, 255), text: "\ud800tail", numbers: [-0, NaN, Infinity], storage };
  for (let i = 0; i < depth; i++) value = [value];
  const position = await writeStoredRecord(storage, value, 42, undefined, scratch);
  const size = new DataView(scratch.buffer).getFloat64(8, true) + 16;
  const read = storage.read;
  storage.read = async (...args) => {
    const bytes = await read(...args);
    scratch.set(bytes, 3);
    return scratch.subarray(3, 3 + bytes.length);
  };
  const decoded = await readStoredRecord(storage, position, undefined, size);
  scratch.fill(0);
  expect(decoded).toEqual({ value, next: 42 });
});

it.each([false, true])("preserves abort reasons after indexed reads (truncated: %s)", async truncated => {
  const storage = backing(4096), scratch = new Uint8Array(4096);
  const position = await writeStoredRecord(storage, { kind: "path" }, -1, undefined, scratch);
  const size = new DataView(scratch.buffer).getFloat64(8, true) + 16;
  const controller = new AbortController(), reason = new Error("stop indexed record"), read = storage.read;
  storage.read = async (...args) => {
    const bytes = await read(...args);
    controller.abort(reason);
    return truncated ? bytes.subarray(1) : bytes;
  };
  await expect(readStoredRecord(storage, position, controller.signal, size)).rejects.toBe(reason);
});

it("rejects mismatched indexed lengths, short reads and trailing bytes", async () => {
  const bytes = new Uint8Array(64), view = new DataView(bytes.buffer);
  view.setFloat64(0, -1, true); view.setFloat64(8, 1, true); bytes[16] = 10;
  const storage: PdfPixelStorage = {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(at, size) { return bytes.subarray(at, at + size); }
  };
  for (const size of [NaN, Infinity, 16, 17.5, 18, 4097])
    await expect(readStoredRecord(storage, 0, undefined, size)).rejects.toThrow("Invalid capture length");
  view.setFloat64(8, 2, true);
  await expect(readStoredRecord(storage, 0, undefined, 18)).rejects.toThrow("Trailing capture bytes");
  storage.read = async () => bytes.subarray(0, 17);
  await expect(readStoredRecord(storage, 0, undefined, 18)).rejects.toThrow("Incomplete capture record");
  storage.read = async () => bytes.subarray(0, 15);
  await expect(readStoredRecord(storage, 0, undefined, 18)).rejects.toThrow("Incomplete capture header");
});
