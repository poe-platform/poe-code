import { expect, it } from "vitest";
import { StoredFontWidths } from "./stored-widths.js";
import { FontWidths } from "./widths.js";
import { PdfFontAllocation } from "./memory.js";

it.each([false, true])(
  "preserves native font width ranges and overrides (overlap: %s)",
  async (overlap) => {
    const bytes = new Uint8Array(2 * 1024 * 1024);
    let end = 0,
      admitted = 0,
      readCount = 0;
    const storage = {
      allocate(n: number) {
        const at = end;
        end += n;
        return at;
      },
      async read(at: number, n: number) {
        expect(n).toBeLessThanOrEqual(4096);
        readCount++;
        return bytes.slice(at, at + n);
      },
      async write(at: number, value: Uint8Array) {
        expect(value.length).toBeLessThanOrEqual(4096);
        bytes.set(value, at);
      }
    };
    const native = new FontWidths(new PdfFontAllocation({})),
      stored = new StoredFontWidths(storage, {
        onAllocation(n) {
          admitted += n;
        }
      });
    for (let i = 0; i < 1024; i++) {
      const low = overlap ? (i * 37) % 300 : i * 4 - 2048,
        width = i % 17 === 0 ? 0 : i * 0.125,
        high = low + 2;
      native.set(low, width, high);
      await stored.set(low, width, high);
    }
    for (const [first, width, last] of [
      [5000.5, -17, 5003.5],
      [1e12, 800, 1e12 + 100],
      [Number.MAX_SAFE_INTEGER - 1, 900, Number.MAX_SAFE_INTEGER]
    ]) {
      native.set(first!, width!, last);
      await stored.set(first!, width!, last);
    }
    for (const code of [
      -Infinity,
      Infinity,
      NaN,
      -2048,
      -2047,
      -0.5,
      0,
      1,
      299,
      300,
      2048,
      5000.5,
      5001,
      5001.5,
      1e12,
      1e12 + 100,
      Number.MAX_SAFE_INTEGER
    ]) {
      expect(await stored.get(code)).toBe(native.get(code));
      expect(await stored.has(code)).toBe(native.has(code));
    }
    const before = readCount;
    expect(await stored.get(1e12)).toBe(800);
    expect(readCount).toBe(before);
    await stored.set(1e12, 0);
    expect(await stored.get(1e12)).toBe(0);
    expect(admitted).toBe(65536);
  }
);

it.each([1, 64, 65].flatMap(count => ["read", "write"].map(mode => ({ count, mode }))))(
  "retains cancellation from a final width $mode after $count records", async ({ mode, count }) => {
  const controller = new AbortController(),
    failure = new Error("cancelled backing"),
    data = new Uint8Array(4096);
  let end = 0,
    armed = false;
  const storage = {
    allocate(n: number) {
      const at = end;
      end += n;
      return at;
    },
    async read(at: number, n: number) {
      if (armed && mode === "read") controller.abort(failure);
      return data.slice(at, at + n);
    },
    async write(at: number, bytes: Uint8Array) {
      data.set(bytes, at);
      if (armed && mode === "write") controller.abort(failure);
    }
  };
  const widths = new StoredFontWidths(storage, { signal: controller.signal });
  for (let i = 0; i < count; i++) await widths.set(65 + i, 600);
  armed = true;
  await expect(mode === "read" ? widths.get(65) : widths.set(65 + count, 600)).rejects.toBe(failure);
});

it("initializes width index nodes before reading newly reserved backend ranges", async () => {
  const data = new Uint8Array(65536),
    written = new Set<number>();
  let end = 0;
  const storage = {
    allocate(n: number) {
      const at = end;
      end += n;
      return at;
    },
    async read(at: number, n: number) {
      for (let i = at; i < at + n; i++)
        if (!written.has(i)) throw Error("uninitialized width index");
      return data.slice(at, at + n);
    },
    async write(at: number, bytes: Uint8Array) {
      data.set(bytes, at);
      for (let i = at; i < at + bytes.length; i++) written.add(i);
    }
  };
  const widths = new StoredFontWidths(storage);
  for (let i = 0; i < 128; i++) await widths.set(i, i + 200);
  expect(await widths.get(0)).toBe(200);
  expect(await widths.get(127)).toBe(327);
});

it("detaches borrowed index reads before mutating a radix node", async () => {
  const data = new Uint8Array(65536);
  let end = 0,
    borrowed: { at: number; bytes: Uint8Array } | undefined;
  const storage = {
    allocate(n: number) {
      const at = end;
      end += n;
      return at;
    },
    async read(at: number, n: number) {
      borrowed = { at, bytes: data.slice(at, at + n) };
      return data.subarray(at, at + n);
    },
    async write(at: number, bytes: Uint8Array) {
      if (borrowed)
        expect(data.subarray(borrowed.at, borrowed.at + borrowed.bytes.length)).toEqual(
          borrowed.bytes
        );
      borrowed = undefined;
      data.set(bytes, at);
    }
  };
  const widths = new StoredFontWidths(storage);
  for (let i = 0; i < 128; i++) await widths.set(i, i + 200);
  expect(await widths.get(0)).toBe(200);
});

it("exposes only the existing bounded resident results and invalidates them on changes", async () => {
  const data = new Uint8Array(65536);
  let end = 0, reads = 0;
  const widths = new StoredFontWidths({
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { reads++; return data.subarray(at, at + length); },
    async write(at, bytes) { data.set(bytes, at); }
  });
  for (const [code, value] of [[0, 0], [1, -0], [2, NaN], [3, Infinity]]) await widths.set(code!, value!);
  for (let code = 0; code < 65; code++) await widths.get(code);
  expect(widths.cached.size).toBe(64);
  expect(widths.cached.has(0)).toBe(false);
  const before = reads;
  expect(widths.cached.get(1)).toBe(-0);
  expect(widths.cached.get(2)).toBeNaN();
  expect(widths.cached.get(3)).toBe(Infinity);
  expect(widths.cached.has(64)).toBe(true);
  expect(widths.cached.get(64)).toBeUndefined();
  expect(reads).toBe(before);
  widths.setDefaults({ 64: 700 });
  expect(widths.cached.size).toBe(0);
  expect(await widths.get(64)).toBe(700);
  await widths.set(64, 0);
  expect(widths.cached.size).toBe(0);
  expect(await widths.get(64)).toBe(0);
});

it("checks the width owner's cancellation before exposing resident results", async () => {
  const controller = new AbortController(), reason = { cancelled: "width owner" };
  const widths = new StoredFontWidths({
    allocate() { throw Error("unexpected allocation"); },
    async read() { throw Error("unexpected read"); },
    async write() { throw Error("unexpected write"); }
  }, { signal: controller.signal });
  expect(await widths.get(65)).toBeUndefined();
  expect(widths.cached.has(65)).toBe(true);
  controller.abort(reason);
  let failure: unknown;
  try { void widths.cached; } catch (error) { failure = error; }
  expect(failure).toBe(reason);
});

it("stores dense width declarations without one index update per record", async () => {
  const data = new Uint8Array(1024 * 1024).fill(0xa5);
  const written = new Uint8Array(data.length);
  let end = 0, writes = 0, allocations = 0;
  const widths = new StoredFontWidths({
    allocate(length) {
      // Interleaved owners need not allocate adjacent ranges.
      allocations++; const at = end; end += length + 17; return at;
    },
    async read(at, length) {
      expect(written.subarray(at, at + length).every(value => value === 1)).toBe(true);
      return data.subarray(at, at + length);
    },
    async write(at, bytes) {
      expect(bytes.length).toBeLessThanOrEqual(4096);
      writes++; data.set(bytes, at); written.fill(1, at, at + bytes.length);
    }
  });
  for (let i = 0; i < 1024; i++) await widths.set(i * 3, i + 100, i * 3 + 1);
  expect(writes).toBeLessThan(1100);
  expect(allocations).toBeLessThan(32);
  for (const i of [0, 1, 62, 63, 64, 65, 127, 128, 511, 1023]) {
    expect(await widths.get(i * 3)).toBe(i + 100);
    expect(await widths.get(i * 3 + 1)).toBe(i + 100);
    expect(await widths.get(i * 3 + 2)).toBeUndefined();
  }
  await widths.set(0, 700, 4000);
  expect(await widths.get(2)).toBe(700);
  expect(await widths.get(3069)).toBe(700);
});


it.each([63, 64, 65, 1024].flatMap(count => [false, true].map(overlap => ({ count, overlap }))))(
  "reads each width block once per lookup ($count records, overlap: $overlap)", async ({ count, overlap }) => {
  const data = new Uint8Array(1024 * 1024).fill(0xa5), written = new Uint8Array(data.length);
  const blocks: number[] = [];
  let end = 0, reads = 0;
  const widths = new StoredFontWidths({
    allocate(length) {
      const at = end; end += length + 17;
      if (length === 64 * 24) blocks.push(at);
      return at;
    },
    async read(at, length) {
      expect(length).toBeLessThanOrEqual(4096);
      expect(written.subarray(at, at + length).every(value => value === 1)).toBe(true);
      if (blocks.some(block => at >= block && at < block + 64 * 24)) reads++;
      return data.subarray(at, at + length);
    },
    async write(at, bytes) { data.set(bytes, at); written.fill(1, at, at + bytes.length); }
  });
  for (let i = 0; i < count; i++) await widths.set(overlap ? count - i : i * 3, i + 100);
  for (const code of [0, 2, 64 * 3, (count - 1) * 3, count * 3]) {
    reads = 0;
    const index = overlap ? count - code : code / 3;
    expect(await widths.get(code)).toBe(Number.isInteger(index) && index >= 0 && index < count ? index + 100 : undefined);
    const blockCount = Math.ceil(count / 64);
    expect(reads).toBeLessThanOrEqual(overlap ? blockCount : Math.ceil(Math.log2(blockCount)) + 1);
  }
});


it("owns width blocks across the lookup continuation", async () => {
  const data = new Uint8Array(4096), scratch = new Uint8Array(4096);
  let end = 0;
  const widths = new StoredFontWidths({
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) {
      scratch.set(data.subarray(at, at + length));
      queueMicrotask(() => queueMicrotask(() => scratch.fill(0)));
      return scratch.subarray(0, length);
    },
    async write(at, bytes) { data.set(bytes, at); }
  });
  for (let i = 0; i < 64; i++) await widths.set(i, i + 100);
  expect(await widths.get(0)).toBe(100);
  expect(await widths.get(63)).toBe(163);
});


it.each([false, true])("preserves truncated width-read errors and abort priority (abort: %s)", async abort => {
  const data = new Uint8Array(4096), controller = new AbortController(), reason = { stopped: true };
  let end = 0, armed = false;
  const widths = new StoredFontWidths({
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) {
      if (armed && abort) controller.abort(reason);
      return data.subarray(at, at + length - (armed ? 1 : 0));
    },
    async write(at, bytes) { data.set(bytes, at); }
  }, { signal: controller.signal });
  for (let i = 0; i < 64; i++) await widths.set(i, 100);
  armed = true;
  if (abort) await expect(widths.get(0)).rejects.toBe(reason);
  else await expect(widths.get(0)).rejects.toThrow("Incomplete font width record");
});

it("yields to cancellation while searching unordered width blocks", async () => {
  const data = new Uint8Array(65536), controller = new AbortController(), reason = { stopped: true };
  let end = 0;
  const widths = new StoredFontWidths({
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return data.subarray(at, at + length); },
    async write(at, bytes) { data.set(bytes, at); }
  }, { signal: controller.signal });
  for (let i = 1024; i > 0; i--) await widths.set(i, i);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(widths.get(-1)).rejects.toBe(reason); }
  finally { clearTimeout(timer); }
});
