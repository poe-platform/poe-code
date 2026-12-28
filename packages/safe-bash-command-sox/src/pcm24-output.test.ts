import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { allMediaAsts } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";
import { writeFormat } from "./formats.js";
import { AudioMemory } from "./memory.js";

vi.mock("@poe-code/mp4-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/mp4-ast")>();
  const formats = actual.allMediaAsts().map(format => ({ ...format, serialize: vi.fn(format.serialize) }));
  return { ...actual, allMediaAsts: () => formats };
});
afterEach(() => vi.clearAllMocks());

// Recorded SoX 14.4.2 -D PCM32 -> PCM24: ties round toward positive infinity.
const samples = [-3, -1, 0, 2].flatMap(i => [0, 127, 128, 129, 255].map(d => i * 256 + d));
const expected = [-3, -3, -2, -2, -2, -1, -1, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 3, 3, 3];
const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.from(samples, value => value / 2 ** 31)] },
  { bitsPerSample: 32 });

function decode24(bytes: Uint8Array, type: string, littleEndian: boolean) {
  let payload = bytes;
  if (type !== "raw") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 12; offset < bytes.length;) {
      const size = view.getUint32(offset + 4, type === "wav");
      const id = new TextDecoder().decode(bytes.subarray(offset, offset + 4));
      if (id === "data" || id === "SSND") {
        payload = bytes.subarray(offset + (id === "SSND" ? 16 : 8), offset + 8 + size);
        break;
      }
      offset += 8 + size + size % 2;
    }
  }
  return Array.from({ length: payload.length / 3 }, (_, i) => {
    const [a, b, c] = payload.subarray(i * 3, i * 3 + 3);
    return (littleEndian ? a! | b! << 8 | c! << 16 : a! << 16 | b! << 8 | c!) << 8 >> 8;
  });
}

it.each([
  { type: "raw", endian: "-L" }, { type: "raw", endian: "-B" },
  { type: "aiff", endian: "-B" }, { type: "aif", endian: "-B" },
  { type: "aifc", endian: "-B" }, { type: "wav", endian: "-L" }
])("rounds signed PCM24 $type $endian without changing the input", async ({ type, endian }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: ["-D", "in.wav", "-b", "24", endian, "-e", "signed-integer", `out.${type}`],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(decode24(await readFuseFile(fs, `/out.${type}`), type, endian === "-L")).toEqual(expected);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(stderr).toEqual([]);
});

it.each(["raw", "aiff"])("saturates PCM24 %s and preserves exact stereo samples", type => {
  const values = [-2147483648, -2147483521, -2147483520, -256, 0, 256, 2147483392, 2147483519, 2147483520, 2147483647];
  const channel = Float64Array.from(values, value => value / 2 ** 31);
  const source = encodeWav({ sampleRate: 8000, channels: [channel, channel.slice().reverse()] }, { bitsPerSample: 32 });
  const bytes = processAudio([source], [], { type, bits: 24 }, { maxSamples: 100 }).outputs[0]!;
  const narrowed = [-8388608, -8388608, -8388607, -1, 0, 1, 8388607, 8388607, 8388607, 8388607];
  expect(decode24(bytes, type, type === "raw"))
    .toEqual(narrowed.flatMap((value, i) => [value, narrowed.at(-i - 1)!]));
});

it.each(["raw", "aiff"])("rejects oversized PCM24 %s before serialization", type => {
  const source = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0.5)] },
    { bitsPerSample: 32, tags: { title: "é🎵" } });
  // AIFF: FORM + COMT + COMM + SSND = 88, NAME = 8 + 6, padded audio = 4.
  const size = type === "raw" ? 3 : 106;
  const serializer = allMediaAsts().find(format => format.id === (type === "raw" ? "s24le" : type))!.serialize;
  expect(() => processAudio([source], [], { type, bits: 24 }, { maxSamples: 10, maxOutputBytes: size - 1 }))
    .toThrow("Output byte limit exceeded");
  expect(serializer).not.toHaveBeenCalled();
  expect(processAudio([source], [], { type, bits: 24 }, { maxSamples: 10, maxOutputBytes: size }).outputs[0])
    .toHaveLength(size);
});

it("charges the PCM24 narrowing pass before serialization", () => {
  const serializer = allMediaAsts().find(format => format.id === "s24le")!.serialize;
  expect(() => processAudio([input], [], { type: "raw", bits: 24 }, { maxSamples: 100, maxWorkSamples: 81 }))
    .toThrow("Audio work limit exceeded");
  expect(serializer).not.toHaveBeenCalled();
  expect(processAudio([input], [], { type: "raw", bits: 24 }, { maxSamples: 100, maxWorkSamples: 101 }).outputs[0])
    .toHaveLength(60);
});

it.each(["raw", "aiff"])("admits PCM24 %s memory before serialization and releases it", type => {
  let live = 0;
  const memory = new AudioMemory({ reserve: bytes => {
    if (live + bytes > 4 * (65536 + 16)) throw new Error("shared memory exhausted");
    live += bytes;
    return () => { live -= bytes; };
  } });
  const serializer = allMediaAsts().find(format => format.id === (type === "raw" ? "s24le" : type))!.serialize;
  try {
    expect(() => writeFormat({ sampleRate: 8000, channels: [Float64Array.of(0.5)] },
      { type }, {}, 24, false, memory, 100, () => {})).toThrow("shared memory exhausted");
    expect(serializer).not.toHaveBeenCalled();
  } finally { memory.release(); }
  expect(live).toBe(0);
});

it("checks cancellation between PCM24 narrowing blocks before serialization", () => {
  const serializer = allMediaAsts().find(format => format.id === "s24le")!.serialize;
  let checks = 0;
  const charge = () => { if (++checks === 3) throw new Error("stop narrowing"); };
  expect(() => writeFormat({ sampleRate: 8000, channels: [new Float64Array(4097)] },
    { type: "raw" }, {}, 24, false, new AudioMemory(), 20000, charge)).toThrow("stop narrowing");
  expect(serializer).not.toHaveBeenCalled();
});
