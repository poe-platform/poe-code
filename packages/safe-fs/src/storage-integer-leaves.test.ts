import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { readFuseDirectory } from "./core.js";
import { IntegerTable, PagedStorage } from "./storage.js";

function backing() {
  const bytes = new Uint8Array(2 * 1024 * 1024), borrowed = new Uint8Array(128);
  let end = 8;
  return {
    get allocated() { return end; },
    allocate(length: number) { const at = end; end += length; return at; },
    async read(at: number, length: number) {
      borrowed.fill(0);
      borrowed.set(bytes.subarray(at, at + length));
      return borrowed.subarray(0, length);
    },
    async write(at: number, value: Uint8Array) { bytes.set(value, at); }
  };
}

async function rows(table: IntegerTable, start?: bigint, end?: bigint) {
  const result = [];
  for await (const row of table.entries(start, end)) result.push(row);
  return result;
}

it.each([1, 2, 8, 128, 4096])("keeps scattered uint64 keys compact with a %i-entry cache", async capacity => {
  const storage = backing(), table = new IntegerTable(storage, capacity);
  const expected = new Map<bigint, bigint>();
  for (let i = 0; i < 1024; i++) {
    const key = BigInt.asUintN(64, BigInt(i) * 11400714819323198485n);
    expected.set(key, BigInt(i));
    await table.set(key, BigInt(i));
  }
  expect(await rows(table)).toEqual([...expected].sort(([a], [b]) => a < b ? -1 : 1));
  expect(storage.allocated).toBeLessThan(1024 * 96);
  for (const [key, value] of expected) expect(await table.get(key)).toBe(value);
});

it.each([1, 2, 8, 128, 4096])("preserves dense radix allocation with a %i-entry cache", async capacity => {
  const storage = backing(), table = new IntegerTable(storage, capacity);
  for (let i = 0n; i < 1024n; i++) await table.set(i, i);
  expect(await rows(table)).toHaveLength(1024);
  expect(storage.allocated).toBe(10504);
});

it.each([1, 2, 8, 128, 4096])("updates mixed keys and full-width values with a %i-entry cache", async capacity => {
  const storage = backing(), table = new IntegerTable(storage, capacity);
  const expected = new Map<bigint, bigint>(), maximum = 0xffffffffffffffffn;
  let seed = 12252n;
  for (let i = 0; i < 384; i++) {
    seed = BigInt.asUintN(64, seed * 6364136223846793005n + 1n);
    const key = [seed, seed & 255n, maximum - (seed & 15n), seed << 32n & maximum,
      0n, maximum, seed % 300n * 256n, seed >> 4n][i % 8]!;
    const value = i % 11 === 0 ? maximum - 1n : seed % maximum;
    await table.set(key, value); expected.set(key, value);
  }
  const sorted = [...expected].sort(([a], [b]) => a < b ? -1 : 1);
  for (const [start, end] of [[0n, maximum + 1n], [0n, 512n], [maximum - 8n, maximum + 1n], [22n, 301n]] as const) {
    expect(await rows(table, start, end)).toEqual(sorted.filter(([key]) => key >= start && key < end));
  }
  for (const [key, value] of expected) expect(await table.get(key)).toBe(value);
  expect(await table.get(0x123456789abcdef0n)).toBeUndefined();
});

it.each([1n, 16n, 1n << 32n])("preserves the previous key after every failed promotion write at distance %s", async delta => {
  for (let failAt = 1; failAt <= 32; failAt++) {
    const storage = backing(), write = storage.write, reason = new Error("promotion write failed");
    const table = new IntegerTable(storage, 1);
    await table.set(0n, 9n);
    expect(await rows(table)).toEqual([[0n, 9n]]);
    await table.set(delta, 17n);
    let writes = 0;
    storage.write = async (at, bytes) => {
      if (++writes === failAt) throw reason;
      await write(at, bytes);
    };
    try { await rows(table); } catch (error) { expect(error).toBe(reason); }
    storage.write = write;
    // Reading the old key evicts the still-dirty colliding key after a failure.
    expect(await table.get(0n)).toBe(9n);
    expect(await rows(table)).toEqual([[0n, 9n], [delta, 17n]]);
  }
});

it("checks revision after reading a singleton and prunes unrelated singleton ranges", async () => {
  const storage = backing(), table = new IntegerTable(storage, 1);
  for (let key = 0n; key < 16n; key++) await table.set(key << 60n | 7n, key);
  await rows(table);
  const read = storage.read;
  let reads = 0, mutate = false;
  storage.read = async (at, length) => {
    reads++;
    const bytes = await read(at, length);
    if (mutate && length === 16) { mutate = false; await table.set(15n << 60n | 7n, 99n); }
    return bytes;
  };
  expect(await rows(table, 5n << 60n, 6n << 60n)).toEqual([[5n << 60n | 7n, 5n]]);
  expect(reads).toBe(2);
  expect(await rows(table, 5n << 60n, 5n << 60n | 7n)).toEqual([]);
  mutate = true;
  await expect(rows(table)).rejects.toThrow("changed during iteration");
});

it.each(["success", "failure", "cancel"])("owns one-page reservations and cleanup after sparse %s", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let live = 0, peak = 0;
  const memoryBudget = { reserve(bytes: number) {
    if (live + bytes > 65536) throw new Error("memory budget exceeded");
    live += bytes; peak = Math.max(peak, live);
    return () => { live -= bytes; };
  } };
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal, memoryBudget });
  const table = new IntegerTable(storage), reason = new Error("backing failure");
  try {
    for (let i = 0n; i < 512n; i++) await table.set(BigInt.asUintN(64, i * 11400714819323198485n), i);
    expect(await rows(table)).toHaveLength(512);
    expect(await table.get(0n)).toBe(0n);
    if (mode !== "success") {
      fs.write = async () => { if (mode === "cancel") controller.abort(reason); throw reason; };
      await expect(storage.append(new Uint8Array(32768))).rejects.toBe(reason);
    }
    expect(peak).toBeLessThanOrEqual(65536);
  } finally { await storage.close(); }
  expect(live).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await fs.destroy();
});

it("updates isolated leaves in place and only splits their colliding prefix", async () => {
  const storage = backing(), table = new IntegerTable(storage, 1);
  await table.set(0n, 0n);
  expect(await rows(table)).toEqual([[0n, 0n]]);
  expect(storage.allocated).toBe(8 + 128 + 16);
  await table.set(0n, 0xfffffffffffffffen);
  expect(await rows(table)).toEqual([[0n, 0xfffffffffffffffen]]);
  expect(storage.allocated).toBe(8 + 128 + 16);
  // A different low nibble promotes through the last level, where the old
  // value's high bit must no longer be interpreted as a singleton tag.
  await table.set(2n, 0x8000000000000000n);
  expect(await rows(table)).toEqual([[0n, 0xfffffffffffffffen], [2n, 0x8000000000000000n]]);
  expect(storage.allocated).toBe(8 + 16 * 128 + 16);
  expect(await table.get(0n)).toBe(0xfffffffffffffffen);
  expect(await table.get(1n)).toBeUndefined();

  const shallow = backing(), sparse = new IntegerTable(shallow, 1);
  await sparse.set(0n, 7n); await rows(sparse);
  await sparse.set(1n << 56n, 9n);
  expect(await rows(sparse)).toEqual([[0n, 7n], [1n << 56n, 9n]]);
  expect(shallow.allocated).toBe(8 + 2 * 128 + 2 * 16);
});

it.each([1, 2])("retries failed singleton creation write %i without publishing incomplete data", async failAt => {
  const storage = backing(), table = new IntegerTable(storage, 1), write = storage.write;
  const reason = new Error("singleton write failed");
  let writes = 0;
  storage.write = async (at, bytes) => { if (++writes === failAt) throw reason; await write(at, bytes); };
  await table.set(0xffffffffffffffffn, 0xfffffffffffffffen);
  await expect(rows(table)).rejects.toBe(reason);
  storage.write = write;
  expect(await rows(table)).toEqual([[0xffffffffffffffffn, 0xfffffffffffffffen]]);
  await table.set(0n, 0n);
  expect(await table.get(0xffffffffffffffffn)).toBe(0xfffffffffffffffen);
});
