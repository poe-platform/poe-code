import {expect, it, vi} from "vitest";
import {ZipDirectoryIndex} from "./zip-index.js";

it("keeps exact keys and numeric records in caller storage across shared prefixes and updates", async () => {
  const bytes = new Uint8Array(1024 * 1024);
  let end = 8;
  const index = new ZipDirectoryIndex({
    allocate(length) {const start = end; end += length; return start;},
    async read(position, length) {expect(length).toBeLessThanOrEqual(4096); return bytes.slice(position, position + length);},
    async write(position, chunk) {bytes.set(chunk, position);}
  });
  const keys = ["", "a", "ab", "abc", "abd", "é", "e", "😀", "a\0", "x".repeat(65535)];
  for (const [i, key] of keys.entries()) await index.set(key, i);
  for (const [i, key] of keys.entries()) expect(await index.get(key)).toBe(i);
  expect(await index.get("absent")).toBeUndefined();
  await index.set("ab", 999);
  expect(await index.get("ab")).toBe(999);
  expect(await index.get("abc")).toBe(3);
});

it("owns index headers before subsequent key reads reuse the storage response buffer", async () => {
  const bytes = new Uint8Array(16384);
  const response = new Uint8Array(4096);
  let end = 8;
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    async read(position, length) {
      response.fill(0);
      response.set(bytes.subarray(position, position + length));
      return response.subarray(0, length);
    },
    async write(position, value) {bytes.set(value, position);}
  });
  await index.set("alpha", 123);
  await index.set("alphabet", 456);
  expect(await index.get("alpha")).toBe(123);
  expect(await index.get("alphabet")).toBe(456);
  await index.set("alpha", 789);
  expect(await index.get("alpha")).toBe(789);
  expect(await index.get("alphabet")).toBe(456);
});

it("rejects truncated key reads instead of turning indexed names into misses", async () => {
  const bytes = new Uint8Array(1024);
  let end = 8, truncate = false;
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    async read(position, length) {return bytes.slice(position, position + (truncate && length !== 32 ? length - 2 : length));},
    async write(position, value) {bytes.set(value, position);}
  });
  await index.set("duplicate", 7);
  truncate = true;
  await expect(index.get("duplicate")).rejects.toThrow("Truncated ZIP index");
  await expect(index.set("duplicate", 8)).rejects.toThrow("Truncated ZIP index");
});

it("matches an independent map across deterministic mixed Unicode keys and repeated updates", async () => {
  const bytes = new Uint8Array(1024 * 1024);
  let end = 8, seed = 1773;
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    async read(position, length) {return bytes.slice(position, position + length);},
    async write(position, value) {bytes.set(value, position);}
  });
  const expected = new Map<string, number>();
  for (let operation = 0; operation < 200; operation++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const key = ["", "prefix", "\0", "😀", "é"][seed % 5]! + String.fromCharCode((seed >>> 8) % 32);
    expected.set(key, operation);
    await index.set(key, operation);
  }
  for (const [key, value] of expected) expect(await index.get(key)).toBe(value);
  for (const key of expected.keys()) expect(await index.get(key + "absent")).toBeUndefined();
});

it("supports workbook-sized keys without rebuilding stored strings", async () => {
  const bytes = new Uint8Array(2 * 1024 * 1024), response = new Uint8Array(4096);
  let end = 8;
  const index = new ZipDirectoryIndex({
    allocate(length) { const position = end; end += length; return position; },
    async read(position, length) { expect(length).toBeLessThanOrEqual(4096); response.set(bytes.subarray(position, position + length)); return response.subarray(0, length); },
    async write(position, chunk) { expect(chunk.length).toBeLessThanOrEqual(4096); bytes.set(chunk, position); }
  }, { maximumKeyLength: Infinity });
  const prefix = "🦀x".repeat(25000), keys = [prefix, prefix + "\0", prefix + "a", prefix.slice(0, -1), prefix + "😀"];
  for (const [i, key] of keys.entries()) await index.set(key, i);
  for (const [i, key] of keys.entries()) expect(await index.get(key)).toBe(i);
  await index.set(prefix, 123); expect(await index.get(prefix)).toBe(123);
  expect(await index.get(prefix + "z")).toBeUndefined();
});

it("cancels long index comparisons before pulling more storage", async () => {
  const bytes = new Uint8Array(200000), controller = new AbortController();
  let end = 8, reads = 0, cancel = false;
  const index = new ZipDirectoryIndex({
    allocate(length) { const position = end; end += length; return position; },
    async read(position, length) { reads++; if (cancel) controller.abort(new Error("stop")); return bytes.slice(position, position + length); },
    async write(position, chunk) { bytes.set(chunk, position); }
  }, { signal: controller.signal });
  await index.set("x".repeat(50000), 1); cancel = true;
  await expect(index.get("x".repeat(50000))).rejects.toThrow("stop");
  expect(reads).toBe(1);
});

it("copies each cached header only once for its caller without reading storage", async () => {
  const read = vi.fn(async () => new Uint8Array(32));
  const index = new ZipDirectoryIndex({allocate: () => 8, read, async write() {}});
  await index.set("", 7);
  const slice = vi.spyOn(Uint8Array.prototype, "slice");
  let calls: number;
  try {
    for (let i = 0; i < 8; i++) await index.get("");
    calls = slice.mock.calls.length;
  } finally {
    slice.mockRestore();
  }
  expect(calls).toBe(8);
  expect(read).not.toHaveBeenCalled();
});

it("refreshes hits within a bounded 128-header LRU and isolates reused read buffers", async () => {
  const response = new Uint8Array(32);
  const read = vi.fn(async (position: number) => {response.fill(position); return response;});
  const index = new ZipDirectoryIndex({allocate: () => 8, read, async write() {}});
  for (let position = 1; position <= 128; position++) await index["header"](position);
  const hit = await index["header"](1);
  expect(hit.getUint8(0)).toBe(1);
  hit.setUint8(0, 255);
  await index["header"](129);
  expect((await index["header"](1)).getUint8(0)).toBe(1);
  await index["header"](2);
  expect(read.mock.calls.map(([position]) => position)).toEqual([
    ...Array.from({length: 128}, (_, i) => i + 1), 129, 2
  ]);
});

it("publishes successful header writes without aliasing their source or failed updates", async () => {
  const bytes = new Uint8Array(128);
  let end = 8, fail = false;
  const sources: Uint8Array[] = [];
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    async read(position, length) {return bytes.subarray(position, position + length);},
    async write(position, value) {
      if (fail) throw new Error("storage write failed");
      bytes.set(value, position);
      sources.push(value);
    }
  });
  await index.set("key", 7);
  for (const source of sources) source.fill(255);
  expect(await index.get("key")).toBe(7);
  fail = true;
  await expect(index.set("key", 9)).rejects.toThrow("storage write failed");
  expect(await index.get("key")).toBe(7);
  fail = false;
  await index.set("key", 11);
  expect(await index.get("key")).toBe(11);
  for (const source of sources) source.fill(255);
  expect(await index.get("key")).toBe(11);
});

it("does not cache failed or truncated header reads", async () => {
  const read = vi.fn<(_: number, length: number) => Promise<Uint8Array>>()
    .mockRejectedValueOnce(new Error("storage read failed"))
    .mockResolvedValueOnce(new Uint8Array(31))
    .mockResolvedValue(new Uint8Array(32));
  const index = new ZipDirectoryIndex({allocate: () => 8, read, async write() {}});
  await expect(index["header"](8)).rejects.toThrow("storage read failed");
  await expect(index["header"](8)).rejects.toThrow("Truncated ZIP index record");
  await index["header"](8);
  await index["header"](8);
  expect(read).toHaveBeenCalledTimes(3);
});

it("checks cancellation even when the header is cached", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => new Uint8Array(32));
  const write = vi.fn(async () => {});
  const index = new ZipDirectoryIndex({allocate: () => 8, read, write}, {signal: controller.signal});
  await index.set("", 7);
  controller.abort(new Error("stop"));
  await expect(index.get("")).rejects.toThrow("stop");
  await expect(index.set("", 9)).rejects.toThrow("stop");
  expect(read).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledTimes(1);
});

it("copies only returned leaves during cached branch traversal and keeps caller headers isolated", async () => {
  const bytes = new Uint8Array(16384);
  let end = 8;
  const read = vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length));
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    read,
    async write(position, chunk) {bytes.set(chunk, position);}
  });
  const keys = ["", "a", "ab", "a\0", "é", "😀"];
  for (const [value, key] of keys.entries()) await index.set(key, value);
  read.mockClear();
  const slice = vi.spyOn(Uint8Array.prototype, "slice");
  let copies: number;
  try {
    for (const [value, key] of keys.entries()) expect(await index.get(key)).toBe(value);
    copies = slice.mock.calls.length;
  } finally {
    slice.mockRestore();
  }
  expect(copies).toBe(keys.length);
  expect(read.mock.calls.every(([, length]) => length !== 32)).toBe(true);

  const root = index["root"];
  const branch = await index["header"](root);
  branch.setFloat64(8, 0, true);
  branch.setFloat64(16, 0, true);
  const leaves = await Promise.all([index["leaf"]("ab"), index["leaf"]("ab")]);
  leaves[0]!.header.setFloat64(8, 999, true);
  expect(leaves[1]!.header.getFloat64(8, true)).toBe(2);
  expect(await index.get("ab")).toBe(2);
  await index.set("ab", 42);
  expect(await index.get("ab")).toBe(42);
  expect(leaves[1]!.header.getFloat64(8, true)).toBe(2);
});

it("refreshes traversed branches without exceeding the cache bound or borrowing storage buffers", async () => {
  const bytes = new Uint8Array(32768), response = new Uint8Array(4096);
  let end = 8;
  const read = vi.fn(async (position: number, length: number) => {
    response.fill(255);
    response.set(bytes.subarray(position, position + length), 7);
    return response.subarray(7, 7 + length);
  });
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    read,
    async write(position, chunk) {bytes.set(chunk, position);}
  });
  for (let i = 0; i < 150; i++) await index.set(`prefix-${i}`, i);
  const root = index["root"];
  await index["header"](root);
  for (const position of [...index["headers"].keys()]) if (position !== root) await index["header"](position);
  expect(index["headers"].keys().next().value).toBe(root);
  read.mockClear();
  expect(await index.get("prefix-0")).toBe(0);
  expect(read.mock.calls.some(([position]) => position === root)).toBe(false);
  expect(index["headers"].has(root)).toBe(true);
  for (let i = 0; i < 150; i++) {
    expect(await index.get(`prefix-${i}`)).toBe(i);
    expect(index["headers"].size).toBeLessThanOrEqual(128);
  }
  const leaf = (await index["leaf"]("prefix-0"))!;
  index["headers"].clear();
  const uncached = (await index["leaf"]("prefix-0"))!;
  response.fill(255);
  expect(uncached.header.getFloat64(8, true)).toBe(0);
  uncached.header.setFloat64(8, 999, true);
  expect((await index["header"](leaf.position)).getFloat64(8, true)).toBe(0);
});

it("checks cancellation between cached branch visits", async () => {
  const bytes = new Uint8Array(1024), controller = new AbortController();
  let end = 8;
  const read = vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length));
  const index = new ZipDirectoryIndex({
    allocate(length) {const position = end; end += length; return position;},
    read,
    async write(position, chunk) {bytes.set(chunk, position);}
  }, {signal: controller.signal});
  await index.set("a", 1);
  await index.set("b", 2);
  read.mockClear();
  const pending = index.get("a");
  controller.abort(new Error("stop traversal"));
  await expect(pending).rejects.toThrow("stop traversal");
  expect(read).not.toHaveBeenCalled();
});
