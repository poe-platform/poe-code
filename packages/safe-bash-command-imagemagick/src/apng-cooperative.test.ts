import { deflateSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import type { ImageByteStorage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";
import { decodeApngSteps, readApng } from "./apng-input.js";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";

afterEach(() => vi.restoreAllMocks());

function animation(width: number, height: number, depth = 8, dispose = 0, partial = false) {
  const header = Buffer.alloc(13), control = Buffer.alloc(8);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = 6;
  control.writeUInt32BE(partial ? 3 : 2);
  const chunks = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
  let sequence = 0;
  for (let index = 0; index < (partial ? 3 : 2); index++) {
    const x = partial && index ? 1 : 0, y = partial && index ? 1 : 0;
    const w = width - x, h = height - y, pixelBytes = depth / 2;
    const frame = Buffer.alloc(26), raw = Buffer.alloc(h * (w * pixelBytes + 1));
    frame.writeUInt32BE(sequence++); frame.writeUInt32BE(w, 4); frame.writeUInt32BE(h, 8);
    frame.writeUInt32BE(x, 12); frame.writeUInt32BE(y, 16);
    frame.writeUInt16BE(index + 1, 20); frame.writeUInt16BE(10, 22);
    frame[24] = dispose; frame[25] = partial && index ? 1 : 0;
    for (let row = 0; row < h; row++) for (let column = 0; column < w; column++) {
      const offset = row * (w * pixelBytes + 1) + 1 + column * pixelBytes;
      if (depth === 16) {
        raw.writeUInt16BE(65535, offset + index * 2); raw.writeUInt16BE(32768, offset + 6);
      } else { raw[offset + index] = 255; raw[offset + 3] = partial ? 128 : 255; }
    }
    chunks.push(makeChunk("fcTL", frame));
    const pixels = deflateSync(raw), prefix = Buffer.alloc(4);
    if (index) prefix.writeUInt32BE(sequence++);
    chunks.push(makeChunk(index ? "fdAT" : "IDAT", index ? Buffer.concat([prefix, pixels]) : pixels));
  }
  return Buffer.concat([...chunks, makeChunk("IEND", new Uint8Array())]);
}

async function observe(bytes: Uint8Array, controller = new AbortController(), fault?: (kind: string, position: number) => void) {
  const memory = new Uint8Array(2 ** 22), frames: StoredRgbaImage[] = [];
  const writes: { position: number; length: number; turns: number; checkpoints: number }[] = [];
  const totals = { allocated: 0, reads: 0, readBytes: 0, writes: 0, writeBytes: 0, sourceReads: 0, sourceBytes: 0 };
  const turns = vi.spyOn(globalThis, "setImmediate");
  let checkpoints = 0;
  registerInternalYieldCheckpoint(controller.signal, () => { checkpoints++; fault?.("checkpoint", writes.length); });
  const storage: ImageByteStorage = {
    allocate(length) { const position = totals.allocated; totals.allocated += length; return position; },
    async read(position, length) {
      fault?.("read", position); totals.reads++; totals.readBytes += length;
      return memory.subarray(position, position + length);
    },
    async write(position, data) {
      totals.writes++; totals.writeBytes += data.length;
      memory.set(data, position);
      writes.push({ position, length: data.length, turns: turns.mock.calls.length, checkpoints });
      fault?.("write", position);
    }
  };
  try {
    await readApng({ size: bytes.length, async read(position, length) {
      fault?.("source", position); totals.sourceReads++; totals.sourceBytes += length;
      return bytes.subarray(position, position + length);
    } }, storage, controller.signal, async (image, index, pages) => {
      expect(index).toBe(frames.length); expect(image.storedDelay!.length).toBe(pages);
      frames.push(image);
    });
    return { memory, frames, writes, totals, turns: turns.mock.calls.length };
  } finally { turns.mockRestore(); }
}

for (const depth of [8, 16]) for (const dispose of [0, 1]) for (const [width, height] of [[1, 1000], [1000, 1], [1, 8200], [8200, 1]]) {
  it(`bounds APNG task turns by bytes at ${width}x${height}, depth=${depth}, disposal=${dispose}`, async () => {
    vi.spyOn(Date, "now").mockReturnValue(0);
    vi.spyOn(performance, "now").mockReturnValue(0);
    const bytes = animation(width!, height!, depth, dispose), result = await observe(bytes);
    // Include the pinned PNG decoder, so tiny rows cannot amplify total task turns.
    expect(result.turns).toBeLessThanOrEqual(32 + 2 * Math.ceil(result.totals.writeBytes / 16384));
    const steps = decodeApngSteps(bytes);
    let next = steps.next(); while (!next.done) next = steps.next();
    expect(result.frames).toHaveLength(2);
    for (const [index, frame] of result.frames.entries()) {
      const position = frame.storedData16?.position ?? frame.position, length = width! * height! * depth / 2;
      const actual = result.memory.slice(position, position + length);
      const expected = next.value[index]!;
      expect(depth === 16 ? new Uint16Array(actual.buffer) : actual).toEqual(expected.data16 ?? expected.data);
      expect(result.memory.slice(frame.position, frame.position + width! * height! * 4)).toEqual(expected.data);
      expect(frame).toMatchObject({ width, height, disposal: 2 });
      expect(await frame.storedDelay!.at(index)).toBe((index + 1) * 100);
      // Separate initialization from blend writes in this output allocation.
      const outputWrites = result.writes.filter(write => write.position >= position && write.position < position + length);
      const blend = outputWrites.slice(Math.ceil(length / 16384));
      expect(blend).toHaveLength(height! * Math.ceil(width! / 4096));
      const blendTurns = blend.at(-1)!.turns - outputWrites[Math.ceil(length / 16384) - 1]!.turns;
      expect(blendTurns).toBeGreaterThanOrEqual(Math.ceil(length / 32768));
      expect(blendTurns).toBeLessThanOrEqual(Math.ceil(length / 16384));
      expect(blend.at(-1)!.checkpoints - outputWrites[Math.ceil(length / 16384) - 1]!.checkpoints).toBeGreaterThanOrEqual(blend.length);
      if (dispose === 1) {
        const clearPosition = frame.position + width! * height! * 4;
        const clearWrites = result.writes.filter(write => write.position >= clearPosition && write.position < clearPosition + length);
        const clear = clearWrites.slice(Math.ceil(length / 16384));
        expect(clear).toHaveLength(blend.length);
        const clearTurns = clear.at(-1)!.turns - clearWrites[Math.ceil(length / 16384) - 1]!.turns;
        expect(clearTurns).toBeGreaterThanOrEqual(Math.ceil(length / 32768));
        expect(clearTurns).toBeLessThanOrEqual(Math.ceil(length / 16384));
        expect(clear.at(-1)!.checkpoints - clearWrites[Math.ceil(length / 16384) - 1]!.checkpoints).toBeGreaterThanOrEqual(clear.length);
      }
    }
  });
}

for (const depth of [8, 16]) for (const dispose of [1, 2]) {
  it(`preserves partial OVER frames and disposal, depth=${depth}, disposal=${dispose}`, async () => {
    const bytes = animation(3, 1700, depth, dispose, true), result = await observe(bytes);
    const steps = decodeApngSteps(bytes);
    let next = steps.next(); while (!next.done) next = steps.next();
    expect(result.frames).toHaveLength(3);
    for (const [index, frame] of result.frames.entries()) {
      const position = frame.storedData16?.position ?? frame.position;
      const actual = result.memory.slice(position, position + 3 * 1700 * depth / 2);
      expect(depth === 16 ? new Uint16Array(actual.buffer) : actual).toEqual(next.value[index]!.data16 ?? next.value[index]!.data);
    }
  });
}

it("preserves exact source and storage accounting", async () => {
  const totals = [];
  for (const dispose of [0, 1]) totals.push((await observe(animation(1, 1000, 8, dispose))).totals);
  expect(totals).toMatchInlineSnapshot(`
    [
      {
        "allocated": 24180,
        "readBytes": 36526,
        "reads": 8039,
        "sourceBytes": 207,
        "sourceReads": 15,
        "writeBytes": 32180,
        "writes": 6010,
      },
      {
        "allocated": 32180,
        "readBytes": 44526,
        "reads": 8041,
        "sourceBytes": 207,
        "sourceReads": 15,
        "writeBytes": 48180,
        "writes": 8012,
      },
    ]
  `);
});

for (const phase of ["blend", "clear"]) for (const mode of ["sync", "queued", "cpu", "read", "write"]) {
  if (phase === "clear" && mode === "read") continue;
  it(`propagates ${mode} failure inside the ${phase} loop`, async () => {
    const bytes = animation(1, 8200, 8, 1), baseline = await observe(bytes);
    const frame = baseline.frames[0]!, start = frame.position + (phase === "clear" ? 8200 * 4 : 0);
    const controller = new AbortController(), reason = new Error(`${phase} ${mode}`);
    let entered = false, writes = 0;
    await expect(observe(bytes, controller, (kind, position) => {
      // The second row avoids the canvas initialization and PNG decoding writes.
      if (kind === "write" && position >= start + 4 && position < start + 8200 * 4) {
        if (!entered && position !== start + 4) return;
        writes++;
        if (position !== start + 4) return;
        entered = true;
        if (mode === "write") throw reason;
        if (mode === "sync") controller.abort(reason);
        if (mode === "queued") setImmediate(() => controller.abort(reason));
      }
      if (mode === "read" && kind === "read" && position === start + 4) { entered = true; throw reason; }
      if (mode === "cpu" && entered && kind === "checkpoint") throw reason;
    })).rejects.toBe(reason);
    expect(entered).toBe(true);
    expect(writes).toBeLessThanOrEqual(mode === "queued" ? 4096 : 1);
  });
}

it("propagates source failures unchanged", async () => {
  const reason = new Error("source failed");
  await expect(observe(animation(1, 10), undefined, kind => { if (kind === "source") throw reason; })).rejects.toBe(reason);
});
