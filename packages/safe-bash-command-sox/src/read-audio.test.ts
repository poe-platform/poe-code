import { afterEach, expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";
import { readAudio } from "./index.js";

afterEach(() => vi.unstubAllGlobals());

it("does not allocate a retained buffer for any of 128 empty stdin chunks", async () => {
  const empty = new Uint8Array(0);
  const allocations = vi.fn((target, args) => Reflect.construct(target, args));
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct: allocations }));
  const context = {
    signal: new AbortController().signal,
    stdin: (async function* () {
      for (let i = 0; i < 128; i++) yield empty;
    })()
  } as unknown as CommandContext;

  expect(await readAudio(context, "-", 1)).toHaveLength(0);
  // Only the final result is allocated, regardless of the number of empty events.
  expect(allocations).toHaveBeenCalledTimes(1);
});

it("preserves WAV bytes interleaved with empty stdin chunks at the byte limit", async () => {
  const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array([0.25])] });
  const empty = new Uint8Array(0);
  let closed = false;
  const context = {
    signal: new AbortController().signal,
    stdin: (async function* () {
      try {
        yield empty;
        yield wav.subarray(0, 16);
        yield empty;
        yield wav.subarray(16);
        yield empty;
      } finally {
        closed = true;
      }
    })()
  } as unknown as CommandContext;

  expect(await readAudio(context, "-", wav.length)).toEqual(wav);
  expect(closed).toBe(true);
});

it("preserves cancellation and closes stdin while skipping empty chunks", async () => {
  const controller = new AbortController();
  const reason = new Error("Stop reading audio");
  let closed = false;
  let yielded = 0;
  const context = {
    signal: controller.signal,
    stdin: (async function* () {
      try {
        for (let i = 0; i < 128; i++) {
          if (i === 64) controller.abort(reason);
          yielded++;
          yield new Uint8Array(0);
        }
      } finally {
        closed = true;
      }
    })()
  } as unknown as CommandContext;

  await expect(readAudio(context, "-", 1)).rejects.toBe(reason);
  expect(yielded).toBe(65);
  expect(closed).toBe(true);
});

it("still rejects excess input bytes and closes stdin after empty chunks", async () => {
  let closed = false;
  const context = {
    signal: new AbortController().signal,
    stdin: (async function* () {
      try {
        yield new Uint8Array(0);
        yield new Uint8Array([1]);
        yield new Uint8Array(0);
        yield new Uint8Array([2]);
      } finally {
        closed = true;
      }
    })()
  } as unknown as CommandContext;

  await expect(readAudio(context, "-", 1)).rejects.toThrow("Input byte limit exceeded");
  expect(closed).toBe(true);
});
