import {deflateSync} from "node:zlib";
import {defaultRuntime} from "@poe-code/compression";
import {afterEach, expect, it, vi} from "vitest";
import {makeChunk, PNG_SIGNATURE} from "./png-chunks.js";
import {decodePngToStorage, type ImageByteStorage} from "./png-storage.js";

// Independent scanlines and Adam7 traversal, with exact expected output samples.
function fixture(width: number, height: number, depth = 8, color = 6, interlace = false) {
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header[8] = depth; header[9] = color; header[12] = Number(interlace);
  const channels = color === 6 ? 4 : 1, bits = depth * channels;
  const sample = (x: number, y: number, channel = 0) => ((x + y * 3 + channel) % 4 * 0x3457) & ((1 << depth) - 1);
  const palette = Uint8Array.of(10,20,30,40,50,60,70,80,90,100,110,120);
  const alpha = Uint8Array.of(0,80,160,255);
  const raw: number[] = [];
  const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
  for (const [x0, y0, dx, dy] of passes as [number, number, number, number][]) {
    if (x0 >= width) continue;
    for (let y = y0; y < height; y += dy) {
      const row = new Uint8Array(Math.ceil(Math.ceil((width - x0) / dx) * bits / 8));
      for (let x = x0, pixel = 0; x < width; x += dx, pixel++) for (let channel = 0; channel < channels; channel++) {
        const value = color === 3 ? (x + y) % 4 : sample(x, y, channel), offset = (pixel * channels + channel) * depth;
        if (depth < 8) row[offset >>> 3]! |= value << (8 - depth - offset % 8);
        else if (depth === 16) {row[offset / 8] = value >>> 8; row[offset / 8 + 1] = value & 255;}
        else row[offset / 8] = value;
      }
      raw.push(0, ...row);
    }
  }
  const expected = new Uint8Array(width * height * 4), expected16 = new Uint16Array(expected.length);
  const indices = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (x + y) % 4; indices[y * width + x] = index;
    for (let channel = 0; channel < 4; channel++) {
      const value = sample(x, y, color === 6 ? channel : 0), offset = (y * width + x) * 4 + channel;
      expected16[offset] = color === 0 && channel === 3 ? 65535 : value;
      expected[offset] = color === 3 ? channel === 3 ? alpha[index]! : palette[index * 3 + channel]!
        : color === 0 && channel === 3 ? 255 : depth === 16 ? value >>> 8 : value * 255 / ((1 << depth) - 1);
    }
  }
  const extras = color === 3 ? [makeChunk("PLTE", palette), makeChunk("tRNS", alpha)] : [];
  const bytes = Buffer.concat([PNG_SIGNATURE, makeChunk("IHDR", header), ...extras,
    makeChunk("pHYs", Uint8Array.of(0,0,14,196,0,0,14,196,1)),
    makeChunk("IDAT", deflateSync(Uint8Array.from(raw))), makeChunk("IEND", new Uint8Array())]);
  return {bytes, expected, expected16, indices};
}

function backing(bytes: Uint8Array, pixels: number) {
  const data = new Uint8Array(pixels * 24 + 4096);
  let end = 0, written = 0, maxWindow = 0;
  const storage: ImageByteStorage = {
    allocate(length) {const position = end; end += length; return position;},
    async read(position, length) {maxWindow = Math.max(maxWindow, length); return data.slice(position, position + length);},
    async write(position, chunk) {maxWindow = Math.max(maxWindow, chunk.length); written += chunk.length; data.set(chunk, position);}
  };
  const source = {size: bytes.length, async read(position: number, length: number) {
    maxWindow = Math.max(maxWindow, length); return bytes.subarray(position, position + length);
  }};
  return {storage, source, data, get allocated() {return end;}, get written() {return written;}, get maxWindow() {return maxWindow;}};
}

afterEach(() => vi.restoreAllMocks());

for (const [depth, color] of [[8,6], [16,6], [1,0], [4,0], [8,0], [16,0], [2,3], [8,3]] as const) {
  it.each([[1,4096,false], [4096,1,false], [513,33,true]] as const)(
    `bounds task turns by bytes with a frozen clock: depth=${depth} color=${color}, %ix%i interlace=%s`,
    async (width, height, interlace) => {
      const {bytes, expected, expected16, indices} = fixture(width, height, depth, color, interlace);
      const state = backing(bytes, width * height), turns: number[] = [];
      let initialTurns = 0;
      vi.spyOn(performance, "now").mockReturnValue(0);
      vi.spyOn(Date, "now").mockReturnValue(0);
      vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => {
        signal.throwIfAborted();
        if (state.allocated) turns.push(state.written); else initialTurns++;
      });
      const image = await decodePngToStorage(state.source, state.storage, new AbortController().signal);
      expect(image).toMatchObject({width, height, format: "png", depth: depth === 16 ? "ushort" : color === 0 && depth < 8 ? "bit" : "uchar", density: 96, isProgressive: interlace});
      expect(state.data.slice(image.position, image.position + expected.length)).toEqual(expected);
      if (depth === 16) {
        const wide = state.data.slice(image.storedData16!.position, image.storedData16!.position + expected16.byteLength);
        expect(new Uint16Array(wide.buffer)).toEqual(expected16);
      }
      if (color === 3) {
        expect(state.data.slice(image.storedPngIndices!.position, image.storedPngIndices!.position + indices.length)).toEqual(indices);
        expect(image.pngPalette?.depth).toBe(depth);
        expect(image.pngPalette?.transparency).toEqual(Uint8Array.of(0,80,160,255));
      }
      expect(state.maxWindow).toBeLessThanOrEqual(4096);
      expect(initialTurns).toBeGreaterThan(0);
      // A task per 16 KiB of work, with at most one bounded window of overshoot.
      expect(turns.length).toBeLessThanOrEqual(Math.floor(state.written / 16384));
      expect(turns.length).toBeGreaterThanOrEqual(Math.floor(state.written / (16384 + 8192)));
      const checkpoints = [0, ...turns, state.written];
      for (let index = 1; index < checkpoints.length; index++) {
        expect(checkpoints[index]! - checkpoints[index - 1]!).toBeLessThanOrEqual(16384 + 8192);
      }
    }
  );
}

it.each(["filter", "pixels"] as const)("preserves synchronous cancellation during %s below the task quantum", async stage => {
  const {bytes} = fixture(256, 1, 16), state = backing(bytes, 256);
  const controller = new AbortController(), reason = {cancel: stage};
  vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => signal.throwIfAborted());
  const originalWrite = state.storage.write;
  const write = vi.spyOn(state.storage, "write");
  write.mockImplementation(async (position, data, options) => {
    await originalWrite(position, data, options);
    // The raw row is allocated after RGBA8 and RGBA16. RGBA16 is written before RGBA8.
    if (position === (stage === "filter" ? 256 * 12 : 256 * 4)) controller.abort(reason);
  });
  await expect(decodePngToStorage(state.source, state.storage, controller.signal)).rejects.toBe(reason);
  expect(write).toHaveBeenCalledTimes(stage === "filter" ? 1 : 2);
});

it.each(["filter", "pixels"] as const)("allows queued cancellation at a periodic %s task", async stage => {
  const {bytes} = fixture(stage === "filter" ? 8192 : 1, stage === "filter" ? 1 : 4096);
  const state = backing(bytes, stage === "filter" ? 8192 : 4096);
  const controller = new AbortController(), reason = {cancel: stage};
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => {
    if (state.allocated) controller.abort(reason);
    signal.throwIfAborted();
  });
  await expect(decodePngToStorage(state.source, state.storage, controller.signal)).rejects.toBe(reason);
  expect(state.written).toBeGreaterThan(0);
  expect(state.written).toBeLessThanOrEqual(16384);
});

it("offers a real initial task before acquiring pixel backing", async () => {
  const {bytes} = fixture(1, 1), state = backing(bytes, 1);
  const controller = new AbortController(), reason = {cancel: "queued"};
  const task = setImmediate(() => controller.abort(reason));
  try {await expect(decodePngToStorage(state.source, state.storage, controller.signal)).rejects.toBe(reason);}
  finally {clearImmediate(task);}
  expect(state.allocated).toBe(0);
});

it("refuses pixel limits before storage allocation", async () => {
  const {bytes} = fixture(1, 4096), state = backing(bytes, 4096);
  await expect(decodePngToStorage(state.source, state.storage, new AbortController().signal, {limitInputPixels: 4095})).rejects.toThrow("pixel limit");
  expect(state.allocated).toBe(0);
});

it.each(["source", "read", "write", "allocate"] as const)("preserves %s failures and stops using capabilities", async operation => {
  const {bytes} = fixture(1, 4096), state = backing(bytes, 4096), reason = {failure: operation};
  vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => signal.throwIfAborted());
  const failure = operation === "source" ? vi.spyOn(state.source, "read") : vi.spyOn(state.storage, operation);
  failure.mockImplementation(() => {throw reason;});
  await expect(decodePngToStorage(state.source, state.storage, new AbortController().signal)).rejects.toBe(reason);
  expect(failure).toHaveBeenCalledTimes(1);
});

it.each([8,16])("runs a real periodic task during %i-bit pixel conversion with a frozen clock", async depth => {
  const {bytes} = fixture(1, 4096, depth), state = backing(bytes, 4096);
  const controller = new AbortController(), reason = {cancel: "pixel task"};
  const write = state.storage.write;
  let task: ReturnType<typeof setImmediate> | undefined;
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(state.storage, "write").mockImplementation(async (position, data, options) => {
    await write(position, data, options);
    if (position === 0) task = setImmediate(() => controller.abort(reason));
  });
  try {await expect(decodePngToStorage(state.source, state.storage, controller.signal)).rejects.toBe(reason);}
  finally {if (task) clearImmediate(task);}
  expect(task).toBeDefined();
  expect(state.written).toBeLessThanOrEqual(16384);
});

it("preserves source faults after decoding starts", async () => {
  const {bytes} = fixture(1, 4096), state = backing(bytes, 4096), reason = {failure: "IDAT read"};
  const read = state.source.read;
  let failures = 0;
  vi.spyOn(state.source, "read").mockImplementation(async (position, length) => {
    if (state.allocated) {failures++; throw reason;}
    return read(position, length);
  });
  await expect(decodePngToStorage(state.source, state.storage, new AbortController().signal)).rejects.toBe(reason);
  expect(failures).toBe(1);
  expect(state.written).toBe(0);
});
