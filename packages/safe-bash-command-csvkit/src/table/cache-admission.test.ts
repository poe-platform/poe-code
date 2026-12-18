import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { createReplayFile } from "./storage.js";
import { CsvkitBlocked } from "../errors.js";
import { defaultLimits, execute, type InvocationContext } from "../engine.js";
import { OwnedArguments } from "../argv.js";
import { utf8Codec } from "../codecs/utf8.js";
import { Runtime } from "../runtime.js";

function budget(limit: number) {
  let bytes = 0;
  return { retain(count: number) {
    bytes += count;
    if (bytes > limit) throw new CsvkitBlocked("retained byte budget exceeded");
  }, get bytes() { return bytes; } };
}

function observeAllocations() {
  const allocations = vi.fn();
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
    allocations(...args);
    return Reflect.construct(target, args);
  } }));
  return allocations;
}

const trap = new Proxy({} as FuseFileSystem, { get() { throw new Error("unexpected backing acquisition"); } });

test("cache refuses its first page before allocating under a 278-byte budget", async () => {
  const ledger = budget(278);
  const file = await createReplayFile(trap, "/", new AbortController().signal, ledger.retain);
  const input = new Uint8Array([42]);
  const allocations = observeAllocations();
  try {
    await expect(file.write(input)).rejects.toThrow("retained byte budget exceeded");
    expect(allocations).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); await file.close(); }
});

test("cache admits an exact-fit page and owned copy and charges every subsequent copy", async () => {
  const ledger = budget(16385);
  const file = await createReplayFile(trap, "/", new AbortController().signal, ledger.retain);
  const input = new Uint8Array([42]);
  try {
    await file.write(input);
    input[0] = 0;
    await file.seal();
    const reader = file.read()[Symbol.asyncIterator]();
    const first = await reader.next();
    expect(first.value).toEqual(new Uint8Array([42]));
    expect(ledger.bytes).toBe(16385);
    await expect(file.read()[Symbol.asyncIterator]().next()).rejects.toThrow("retained byte budget exceeded");
    expect(first.value).toEqual(new Uint8Array([42]));
    await reader.return?.();
  } finally { await file.close(); }
});

test("writes reuse an admitted page and each read owns independent bytes", async () => {
  const ledger = budget(16384 + 4);
  const file = await createReplayFile(trap, "/", new AbortController().signal, ledger.retain);
  try {
    await file.write(new Uint8Array([1]));
    await file.write(new Uint8Array([2]));
    expect(ledger.bytes).toBe(16384);
    await file.seal();
    const first = file.read()[Symbol.asyncIterator](), second = file.read()[Symbol.asyncIterator]();
    const copy = (await first.next()).value!;
    copy[0] = 99;
    expect((await second.next()).value).toEqual(new Uint8Array([1, 2]));
    expect(copy).toEqual(new Uint8Array([99, 2]));
    expect(ledger.bytes).toBe(16388);
    await first.return?.();
    await second.return?.();
  } finally { await file.close(); }
});

test("cache refuses a read copy before allocation when only its page fits", async () => {
  const ledger = budget(16384);
  const file = await createReplayFile(trap, "/", new AbortController().signal, ledger.retain);
  await file.write(new Uint8Array([42]));
  await file.seal();
  const allocations = observeAllocations();
  try {
    await expect(file.read()[Symbol.asyncIterator]().next()).rejects.toThrow("retained byte budget exceeded");
    expect(allocations).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); await file.close(); }
});

test.each([32767, 32768])("cache admits the second page only when both pages fit (%i)", async limit => {
  const ledger = budget(limit);
  const file = await createReplayFile(trap, "/", new AbortController().signal, ledger.retain);
  await file.write(new Uint8Array(16384));
  const input = new Uint8Array([7]);
  const allocations = observeAllocations();
  try {
    if (limit === 32767) {
      await expect(file.write(input)).rejects.toThrow("retained byte budget exceeded");
      expect(allocations).not.toHaveBeenCalled();
    } else {
      await file.write(input);
      expect(allocations).toHaveBeenCalledExactlyOnceWith(16384);
      expect(ledger.bytes).toBe(32768);
    }
  } finally { vi.unstubAllGlobals(); await file.close(); }
});

test.each(["abort", "close"])("cache %s stops new admissions and preserves yielded ownership", async action => {
  const ledger = budget(Infinity), controller = new AbortController();
  const file = await createReplayFile(trap, "/", controller.signal, ledger.retain);
  await file.write(new Uint8Array([42]));
  await file.seal();
  const reader = file.read()[Symbol.asyncIterator]();
  const first = await reader.next();
  if (action === "abort") controller.abort(new Error("cancelled"));
  await file.close();
  await file.close();
  const retained = ledger.bytes;
  await expect(file.write(new Uint8Array([1]))).rejects.toThrow();
  await expect(file.read()[Symbol.asyncIterator]().next()).rejects.toThrow();
  expect(ledger.bytes).toBe(retained);
  expect(first.value).toEqual(new Uint8Array([42]));
  await reader.return?.();
});

test("cache spills only after 64 KiB and admits retained-backend read copies", async () => {
  const fs = createMemoryFuseFileSystem(), ledger = budget(65536 + 16384);
  const acquire = vi.spyOn(fs, "createAnonymous");
  const file = await createReplayFile(fs, "/", new AbortController().signal, ledger.retain);
  try {
    for (let page = 0; page < 4; page++) await file.write(new Uint8Array(16384).fill(page + 1));
    expect(ledger.bytes).toBe(65536);
    expect(acquire).not.toHaveBeenCalled();
    await file.write(new Uint8Array([5]));
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(ledger.bytes).toBe(65536);
    await file.seal();
    const reader = file.read()[Symbol.asyncIterator]();
    const first = await reader.next();
    expect(first.value).toEqual(new Uint8Array(16384).fill(1));
    expect(ledger.bytes).toBe(81920);
    await expect(reader.next()).rejects.toThrow("retained byte budget exceeded");
    expect(first.value).toEqual(new Uint8Array(16384).fill(1));
  } finally { await file.close(); acquire.mockRestore(); }
});

test.each([278, Infinity])("csvsort supplies its invocation ledger to the real cache (%s)", async maxRetainedBytes => {
  const input = new TextEncoder().encode("x\naaaaaaaaaaaaaaaa\nbbbbbbbbbbbbbbbb\n");
  const context: InvocationContext = {
    cwd: "/", fs: { createReplayFile: ({ signal, retain }) => createReplayFile(trap, "/", signal, retain),
      async readFile() { throw new Error("unexpected read"); }, async writeFile() {} },
    stdin: (async function* () { yield input; })(), stdinIsDefault: false,
    stdout: { async write() {} }, stderr: { async write() {} },
    terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
    env: {}, codecs: [utf8Codec], compression: [], databases: [],
    locale: { profile: "C", timezone: "UTC", formatNumber: String }, clock: { now: () => 0 },
    limits: { ...defaultLimits, maxRetainedBytes }, signal: new AbortController().signal, registerCleanup() {}
  };
  const argv = new OwnedArguments(["-y0", "-I"].map(value => new TextEncoder().encode(value)), defaultLimits);
  const retention = vi.spyOn(Runtime.prototype, "retain"), allocations = observeAllocations();
  try {
    expect(await execute("csvsort", { ...context, argv })).toBe(maxRetainedBytes === 278 ? 78 : 0);
    const pages = allocations.mock.calls.filter(([size]) => size === 16384).length;
    if (maxRetainedBytes === 278) expect(pages).toBe(0);
    else {
      expect(pages).toBeGreaterThan(0);
      expect(retention.mock.calls.filter(([size]) => size === 16384)).toHaveLength(pages);
    }
  } finally { vi.unstubAllGlobals(); retention.mockRestore(); }
});
