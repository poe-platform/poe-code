import {expect, it, vi} from "vitest";
import {RustLzwEncoder} from "safe-bash-byte-codec-engine";
import {encodeTiffStripChunks} from "./tiff-stream.js";

it.each(["input failure", "consumer return"])("closes the native LZW stream after %s", async mode => {
  const close = vi.spyOn(RustLzwEncoder.prototype, "close");
  const failure = new Error("pixel input failed");
  let released = false;
  async function* input() {
    try {yield new Uint8Array(64 * 4); if (mode === "input failure") throw failure;}
    finally {released = true;}
  }
  const chunks = encodeTiffStripChunks(64, 2, input(), "lzw", 7);
  try {
    if (mode === "input failure") {
      await expect(async () => {for await (const ignored of chunks) { /* Drain. */ }}).rejects.toBe(failure);
    } else {
      expect((await chunks.next()).done).toBe(false);
      await chunks.return(undefined);
    }
    expect(released).toBe(true);
    expect(close).toHaveBeenCalled();
    for (const codec of close.mock.contexts) {
      if (!(codec instanceof RustLzwEncoder)) throw new Error("Unexpected LZW receiver");
      expect(() => codec.push(new Uint8Array()).next()).toThrow("closed");
    }
  } finally {await chunks.return(undefined); close.mockRestore();}
});

it("observes timer cancellation within a large LZW row", async () => {
  const controller = new AbortController(), failure = new Error("stop LZW");
  let seed = 17, released = false, timer: ReturnType<typeof setTimeout> | undefined;
  const pixels = Uint8Array.from({length: 20000 * 4}, () => {seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24;});
  async function* input() {try {yield pixels;} finally {released = true;}}
  let emitted = 0;
  try {
    await expect(async () => {
      for await (const bytes of encodeTiffStripChunks(20000, 1, input(), "lzw", 17, controller.signal)) {
        timer ??= setTimeout(() => controller.abort(failure), 0);
        emitted += bytes.length;
      }
    }).rejects.toBe(failure);
    expect(emitted).toBeGreaterThan(0);
    expect(emitted).toBeLessThan(32768);
    expect(released).toBe(true);
  } finally {clearTimeout(timer);}
});
