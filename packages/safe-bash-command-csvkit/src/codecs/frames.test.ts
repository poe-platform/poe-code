import { afterEach, expect, test, vi } from "vitest";
import { decodeFrames } from "./frames.js";
import { utf8Codec } from "./utf8.js";
import { pythonCodecs, resolveCodec } from "./python.js";
import { run } from "../engine.js";
import { CsvkitBlocked } from "../errors.js";
import type { ByteSource } from "../contracts.js";

function spyFrames() {
  const allocations = vi.fn();
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      if (args[0] === 8192) allocations();
      return Reflect.construct(target, args);
    }
  }));
  return allocations;
}

afterEach(() => vi.unstubAllGlobals());

test("csvcut refuses the decode window before allocation or input acquisition", async () => {
  const input = new TextEncoder().encode("a\n2\n");
  const next = vi.fn(async () => ({ done: false as const, value: input }));
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  const cleanups: (() => Promise<void>)[] = [];
  let stderr = "";
  const allocations = spyFrames();
  try {
    const status = await run({ command: "csvcut" }, {
      cwd: "/", env: {},
      fs: { async readFile() { throw Error("unexpected read"); }, async writeFile() { throw Error("unexpected write"); } },
      stdin: { [Symbol.asyncIterator]: () => ({ next, return: close }) }, stdinIsDefault: false,
      stdout: { async write() { throw Error("unexpected output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      codecs: [utf8Codec], compression: [], databases: [],
      locale: { profile: "C", timezone: "UTC", formatNumber: () => "" }, clock: { now: () => 0 },
      terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
      limits: { maxRetainedBytes: 1 }, signal: new AbortController().signal,
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(status).toBe(78);
    expect(stderr).toContain("retained byte budget exceeded");
    expect(allocations).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  } finally { await Promise.all(cleanups.map(cleanup => cleanup())); }
  expect(close).not.toHaveBeenCalled(); // No source was acquired.
});

test.each([1, 8192, 8193, 16384])("%i input bytes use one admitted decode window", async size => {
  const input = new Uint8Array(size).fill(97);
  for (const cap of [8191, 8192]) {
    const allocations = spyFrames();
    let retained = 0;
    const retain = (bytes: number): void => {
      expect(allocations).not.toHaveBeenCalled();
      retained += bytes;
      if (retained > cap) throw new CsvkitBlocked("retained byte budget exceeded");
    };
    let output = "";
    const read = async (): Promise<void> => {
      for await (const frame of decodeFrames((async function* () { yield input; })(), new AbortController().signal, retain)) {
        output += new TextDecoder().decode(frame);
      }
    };
    if (cap < 8192) {
      await expect(read()).rejects.toThrow("retained byte budget exceeded");
      expect(allocations).not.toHaveBeenCalled();
    } else {
      await read();
      expect(output).toBe("a".repeat(size));
      expect(allocations).toHaveBeenCalledTimes(1);
      expect(retained).toBe(8192);
    }
    vi.unstubAllGlobals();
  }
});

test.each(["utf-8-sig", "cp1252", "utf-16-le"])("%s streaming decoder admits its window", async encoding => {
  const { codec } = resolveCodec(pythonCodecs, encoding);
  const allocations = spyFrames();
  const source = { [Symbol.asyncIterator]: vi.fn() };
  const retain = vi.fn(() => { throw new CsvkitBlocked("scratch refused"); });
  await expect(codec.decodeStream!(source, encoding, new AbortController().signal, retain)[Symbol.asyncIterator]().next())
    .rejects.toThrow("scratch refused");
  expect(retain).toHaveBeenCalledWith(8192);
  expect(allocations).not.toHaveBeenCalled();
  expect(source[Symbol.asyncIterator]).not.toHaveBeenCalled();
});

test("UTF-8 BOM and multibyte splits preserve two frames without reading ahead", async () => {
  const text = "a".repeat(8188) + "€\n";
  const input = new TextEncoder().encode("\ufeff" + text);
  let pulls = 0, closed = 0;
  const source: ByteSource = { async *[Symbol.asyncIterator]() {
    try {
      for (const part of [input.subarray(0, 1), input.subarray(1, 2), input.subarray(2, 8192), input.subarray(8192)]) {
        pulls++; yield part;
      }
    } finally { closed++; }
  } };
  const retain = vi.fn();
  const allocations = spyFrames();
  const decoder = utf8Codec.decodeStream!(source, "utf-8-sig", new AbortController().signal, retain)[Symbol.asyncIterator]();
  expect(await decoder.next()).toEqual({ done: false, value: "a".repeat(8188) });
  expect(pulls).toBe(3);
  expect(await decoder.next()).toEqual({ done: false, value: "€\n" });
  expect(pulls).toBe(4);
  expect(await decoder.next()).toEqual({ done: false, value: "" });
  expect((await decoder.next()).done).toBe(true);
  expect(closed).toBe(1);
  expect(retain).toHaveBeenCalledExactlyOnceWith(8192);
  expect(allocations).toHaveBeenCalledTimes(1);
});

test("cancellation after a frame closes the source without another pull", async () => {
  const input = new Uint8Array(8192).fill(97);
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let pulls = 0, closed = 0;
  const source: ByteSource = { async *[Symbol.asyncIterator]() {
    try { while (true) { pulls++; yield input; } }
    finally { closed++; }
  } };
  const frames = decodeFrames(source, controller.signal, vi.fn());
  expect((await frames.next()).value?.length).toBe(8192);
  controller.abort(reason);
  await expect(frames.next()).rejects.toBe(reason);
  expect(pulls).toBe(1);
  expect(closed).toBe(1);
});

test("source failure flushes the partial frame and preserves cleanup", async () => {
  const failure = new Error("read failed");
  let closed = 0;
  const source: ByteSource = { async *[Symbol.asyncIterator]() {
    try { yield Uint8Array.of(97); throw failure; }
    finally { closed++; }
  } };
  const frames = decodeFrames(source, new AbortController().signal, vi.fn());
  expect(await frames.next()).toEqual({ done: false, value: Uint8Array.of(97) });
  await expect(frames.next()).rejects.toBe(failure);
  expect(closed).toBe(1);
});


test("an already cancelled decoder neither admits nor allocates a window", async () => {
  const reason = new Error("cancelled before decode");
  const allocations = spyFrames();
  const retain = vi.fn();
  const source = { [Symbol.asyncIterator]: vi.fn() };
  await expect(decodeFrames(source, AbortSignal.abort(reason), retain).next()).rejects.toBe(reason);
  expect(retain).not.toHaveBeenCalled();
  expect(allocations).not.toHaveBeenCalled();
  expect(source[Symbol.asyncIterator]).not.toHaveBeenCalled();
});
