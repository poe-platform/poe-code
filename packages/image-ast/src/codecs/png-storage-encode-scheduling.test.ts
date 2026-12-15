import {createHash} from "node:crypto";
import {defaultRuntime} from "@poe-code/compression";
import {afterEach, expect, it, vi} from "vitest";
import {decodePngImage} from "./png.js";
import {encodePngFromStorage, type StoredPngEncodeOptions, type StoredRgbaImage} from "./png-storage.js";

afterEach(() => vi.restoreAllMocks());

function fixture(width: number, height: number, depth = 8, gray = false, reducible = false) {
  const data = new Uint8Array(width * height * 4), data16 = new Uint16Array(data.length);
  for (let pixel = 0; pixel < width * height; pixel++) for (let channel = 0; channel < 4; channel++) {
    const value = channel === 3 ? 255 : ((pixel + (gray ? 0 : channel)) % 4) * 85;
    data16[pixel * 4 + channel] = value * 257 - (depth === 16 && !reducible && value > 0 && channel !== 3 ? 1 : 0);
    data[pixel * 4 + channel] = data16[pixel * 4 + channel]! >>> 8;
  }
  const memory = Buffer.concat([data, new Uint8Array(data16.buffer)]);
  const storage = {
    allocate: vi.fn(), write: vi.fn(),
    read: vi.fn(async (offset: number, length: number) => memory.subarray(offset, offset + length))
  };
  const image: StoredRgbaImage = {
    position: 0, width, height, format: "png", space: gray ? "b-w" : "srgb",
    channels: gray ? 1 : 4, hasAlpha: !gray, depth: depth === 16 ? "ushort" : "uchar", bitsPerSample: depth,
    density: 144, gamma: 0.45455, properties: {comment: "retained pixels"},
    ...(depth === 16 ? {storedData16: {position: data.length, length: data.length}} : {})
  };
  return {image, storage, data, data16};
}

async function collect(iterator: AsyncGenerator<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of iterator) chunks.push(chunk);
  return chunks;
}

const cases: {name: string; depth: number; gray?: boolean; reducible?: boolean; options: StoredPngEncodeOptions}[] = [
  {name: "explicit RGBA8", depth: 8, options: {pngColorType: 6, pngBitDepth: 8}},
  {name: "explicit RGBA16", depth: 16, options: {pngColorType: 6, pngBitDepth: 16}},
  {name: "automatic RGBA8", depth: 8, options: {}},
  {name: "automatic RGBA16", depth: 16, options: {}},
  {name: "reduced RGBA16", depth: 16, reducible: true, options: {}},
  {name: "packed gray", depth: 8, gray: true, options: {}},
  {name: "gray16", depth: 16, gray: true, options: {pngBitDepth: 16}},
  {name: "palette", depth: 8, options: {pngColorType: 3}},
  {name: "exact palette", depth: 8, options: {palette: true}}
];

for (const entry of cases) it.each([[1,10000,false], [10000,1,false], [513,33,true]] as const)(
  `${entry.name} bounds byte work with frozen clocks at %ix%i, interlace=%s`, async (width, height, interlace) => {
    const {image, storage, data, data16} = fixture(width, height, entry.depth, entry.gray, entry.reducible);
    const turns: number[] = [];
    let readBytes = 0;
    const read = storage.read.getMockImplementation()!;
    storage.read.mockImplementation(async (offset, length) => {readBytes += length; return read(offset, length);});
    vi.spyOn(Date, "now").mockReturnValue(0);
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => {signal.throwIfAborted(); turns.push(readBytes);});
    const chunks = await collect(encodePngFromStorage(image, storage, new AbortController().signal, {...entry.options, pngInterlace: interlace, density: 144}));
    const png = Buffer.concat(chunks), decoded = decodePngImage(png);
    expect(decoded).toMatchObject({width, height, gamma: 0.45455, density: 144, properties: {comment: "retained pixels"}, isProgressive: interlace});
    expect(decoded.data).toEqual(data);
    if (entry.depth === 16 && !entry.reducible) expect(decoded.data16).toEqual(data16);
    // Captured before changing scheduling: bytes, reads and output boundaries stay exact.
    expect({sha256: createHash("sha256").update(png).digest("hex"), reads: storage.read.mock.calls.length,
      readBytes, chunks: chunks.map(chunk => chunk.length)}).toMatchSnapshot();
    expect(Math.max(...storage.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(4096);
    expect(turns[0]).toBe(0);
    expect(turns.length).toBeLessThanOrEqual(1 + Math.floor(readBytes / 16384));
    expect(turns.length).toBeGreaterThanOrEqual(1 + Math.floor(readBytes / (16384 + 4096)));
    const checkpoints = [...turns, readBytes];
    for (let index = 1; index < checkpoints.length; index++) {
      expect(checkpoints[index]! - checkpoints[index - 1]!).toBeLessThanOrEqual(16384 + 4096);
    }
  }
);

it("offers a real initial task even for one pixel", async () => {
  const {image, storage} = fixture(1, 1), controller = new AbortController(), reason = new Error("queued");
  const task = setImmediate(() => controller.abort(reason));
  try {await expect(collect(encodePngFromStorage(image, storage, controller.signal))).rejects.toBe(reason);}
  finally {clearImmediate(task);}
  expect(storage.read).not.toHaveBeenCalled();
});

it("checks pre-abort before scheduling or reading", async () => {
  const {image, storage} = fixture(1, 1), controller = new AbortController(), reason = new Error("pre-abort");
  controller.abort(reason);
  const turn = vi.spyOn(defaultRuntime, "yieldTurn");
  await expect(collect(encodePngFromStorage(image, storage, controller.signal))).rejects.toBe(reason);
  expect(turn).not.toHaveBeenCalled();
  expect(storage.read).not.toHaveBeenCalled();
});

it.each(["sync", "queued", "failure"] as const)("preserves %s interruption after partial output", async mode => {
  const {image, storage} = fixture(1, 10000), controller = new AbortController(), reason = new Error(mode);
  const chunks: Uint8Array[] = [];
  let task: ReturnType<typeof setImmediate> | undefined;
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  const read = storage.read.getMockImplementation()!;
  storage.read.mockImplementation(async (offset, length) => {
    if (storage.read.mock.calls.length === 1) {
      if (mode === "failure") throw reason;
      if (mode === "sync") controller.abort(reason);
      else task = setImmediate(() => controller.abort(reason));
    }
    return read(offset, length);
  });
  const run = async () => {
    for await (const chunk of encodePngFromStorage(image, storage, controller.signal, {compressionLevel: 0})) chunks.push(chunk);
  };
  try {await expect(run()).rejects.toBe(reason);}
  finally {if (task) clearImmediate(task);}
  expect(chunks.length).toBeGreaterThanOrEqual(2);
  expect(storage.read.mock.calls.length).toBeLessThanOrEqual(mode === "queued" ? 4096 : 1);
  expect(chunks.some(chunk => Buffer.from(chunk.subarray(4, 8)).toString() === "IEND")).toBe(false);
});

it("stops storage reads and task turns while downstream holds an IDAT chunk", async () => {
  const {image, storage} = fixture(1, 10000);
  const turn = vi.spyOn(defaultRuntime, "yieldTurn");
  const iterator = encodePngFromStorage(image, storage, new AbortController().signal, {compressionLevel: 0});
  try {
    let next = await iterator.next();
    while (!next.done && Buffer.from(next.value.subarray(4, 8)).toString() !== "IDAT") next = await iterator.next();
    expect(next.done).toBe(false);
    const reads = storage.read.mock.calls.length, turns = turn.mock.calls.length;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(storage.read).toHaveBeenCalledTimes(reads);
    expect(turn).toHaveBeenCalledTimes(turns);
  } finally {await iterator.return(undefined);}
});
