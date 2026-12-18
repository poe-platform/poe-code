import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectBytes } from "../src/contracts/io.js";

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.stubGlobal("setImmediate", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function readySource(sync: boolean, chunkSize: number, count = 256) {
  const chunk = new Uint8Array(chunkSize);
  let pulls = 0;
  const pull = vi.fn((): IteratorResult<Uint8Array> => {
    if (pulls++ === count) return { done: true, value: undefined };
    chunk.fill(pulls - 1);
    return { done: false, value: chunk };
  });
  const next = vi.fn(async () => {
    expect(sync).toBe(false);
    return pull();
  });
  const close = vi.fn(async (): Promise<IteratorResult<Uint8Array>> => ({ done: true, value: undefined }));
  const source = { [Symbol.asyncIterator]: vi.fn(() => ({
    ...(sync ? { tryNextSync: pull } : {}), next, return: close,
  })) };
  return { source, pull, close };
}

for (const sync of [false, true]) {
  for (const chunkSize of [0, 1]) {
    it(`delivers queued cancellation at 64 pulls with sync=${sync}, chunkSize=${chunkSize}`, async () => {
      const { source, pull, close } = readySource(sync, chunkSize);
      const controller = new AbortController();
      const reason = new Error("stop collecting");
      const events: string[] = [];
      const timer = setTimeout(() => { events.push("abort"); controller.abort(reason); }, 0);
      const turns = vi.spyOn(globalThis, "setTimeout");
      try {
        await expect(collectBytes(source, {
          signal: controller.signal, maxBytes: chunkSize * 256, maxMemoryBytes: chunkSize * 385,
        }).then(bytes => bytes.length)).rejects.toBe(reason);
        events.push("rejected");
        expect(events).toEqual(["abort", "rejected"]);
        expect(turns).toHaveBeenCalledTimes(1);
        expect(pull).toHaveBeenCalledTimes(64);
        expect(close).toHaveBeenCalledTimes(1);
      } finally { clearTimeout(timer); }
    });
  }

  it(`yields across multiple boundaries without prefetch and snapshots reused chunks with sync=${sync}`, async () => {
    const { source, pull, close } = readySource(sync, 1);
    const schedule = globalThis.setTimeout;
    const turns: number[][] = [];
    vi.stubGlobal("setTimeout", (resume: () => void) => {
      const pulls = pull.mock.calls.length;
      return schedule(() => {
        turns.push([pulls, pull.mock.calls.length]);
        resume();
      }, 0);
    });
    const result = await collectBytes(source, { maxBytes: 256, maxMemoryBytes: 385 });
    expect(turns).toEqual([[64, 64], [128, 128], [192, 192], [256, 256]]);
    expect(result).toEqual(Uint8Array.from({ length: 256 }, (_, index) => index));
    expect(pull).toHaveBeenCalledTimes(257);
    expect(close).not.toHaveBeenCalled();
  });
}

it("offers a host turn after 65,536 copied bytes before the pull boundary", async () => {
  const { source, pull, close } = readySource(false, 32768, 3);
  const controller = new AbortController();
  const reason = new Error("stop large chunks");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(collectBytes(source, { signal: controller.signal }).then(bytes => bytes.length)).rejects.toBe(reason);
    expect(pull).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { clearTimeout(timer); }
});

it.each([false, 0, "", null])("preserves queued falsey cancellation %s over cleanup failure", async reason => {
  const { source, pull, close } = readySource(false, 1);
  close.mockRejectedValue(new Error("cleanup failed"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(collectBytes(source, { signal: controller.signal }).then(bytes => bytes.length)).rejects.toBe(reason);
    expect(pull).toHaveBeenCalledTimes(64);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { clearTimeout(timer); }
});

it("rejects pre-abort without acquiring the source", async () => {
  const { source } = readySource(false, 1);
  const controller = new AbortController();
  controller.abort(false);
  await expect(collectBytes(source, { signal: controller.signal })).rejects.toBe(false);
  expect(source[Symbol.asyncIterator]).not.toHaveBeenCalled();
});

it("collects empty chunks across host turns with zero byte and memory budgets", async () => {
  const { source, pull, close } = readySource(false, 0);
  const turns = vi.spyOn(globalThis, "setTimeout");
  expect(await collectBytes(source, { maxBytes: 0, maxMemoryBytes: 0 })).toEqual(new Uint8Array(0));
  expect(turns).toHaveBeenCalledTimes(4);
  expect(pull).toHaveBeenCalledTimes(257);
  expect(close).not.toHaveBeenCalled();
});

it("cancels pending next without awaiting noncooperative cleanup or pulling again", async () => {
  const next = vi.fn(() => new Promise<IteratorResult<Uint8Array>>(() => {}));
  const close = vi.fn(() => new Promise<IteratorResult<Uint8Array>>(() => {}));
  const controller = new AbortController();
  const collecting = collectBytes({ [Symbol.asyncIterator]: () => ({ next, return: close }) }, {
    signal: controller.signal,
  });
  controller.abort(null);
  await expect(collecting).rejects.toBe(null);
  expect(next).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it("admits the geometric replacement peak before allocating at pull 129", async () => {
  const { source, pull, close } = readySource(false, 1);
  const Native = Uint8Array;
  const allocations: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(Native, {
    construct(target, args) {
      const result = Reflect.construct(target, args) as Uint8Array;
      allocations.push(result.byteLength);
      return result;
    },
  }));
  await expect(collectBytes(source, { maxBytes: 256, maxMemoryBytes: 384 }))
    .rejects.toMatchObject({ code: "EFBIG" });
  expect(allocations).toEqual([0, 1, 2, 4, 8, 16, 32, 64, 128]);
  expect(pull).toHaveBeenCalledTimes(129);
  expect(close).toHaveBeenCalledTimes(1);
});

it("rejects byte overflow on the third pull and preserves it over cleanup failure", async () => {
  const { source, pull, close } = readySource(false, 1);
  close.mockRejectedValue(new Error("cleanup failed"));
  await expect(collectBytes(source, { maxBytes: 2 })).rejects.toMatchObject({ code: "EFBIG" });
  expect(pull).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenCalledTimes(1);
});
