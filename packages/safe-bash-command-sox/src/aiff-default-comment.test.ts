import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { aiffAst, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { AudioMemory } from "./memory.js";
import { writeFormat } from "./formats.js";

// SoX 14.4.2 -D: AIFF starts with this single 26-byte COMT payload.
// The four timestamp bytes vary; marker zero and the padded text are fixed.
const comment = "0000001050726f63657373656420627920536f58";
const samples = Array.from({ length: 67 }, (_, i) => (i - 33) * 256);

it.each([
  { name: "copy", inputs: 1, effects: [], expected: samples },
  { name: "trim", inputs: 1, effects: ["trim", "3s", "5s"], expected: samples.slice(3, 8) },
  { name: "concatenate", inputs: 2, effects: [], expected: [...samples, ...samples] },
  { name: "gain", inputs: 1, effects: ["vol", "0.5"], expected: samples.map(n => n / 2) }
].flatMap(config => [1, 2].map(channels => ({ ...config, channels }))))
("writes the default AIFF comment for $name with $channels channels", async ({ inputs, effects, expected, channels }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000,
    channels: Array.from({ length: channels }, () => Float64Array.from(samples, n => n / 32768))
  }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr = vi.fn();
  let live = 0;
  const context = {
    command: "sox", args: ["-D", ...Array<string>(inputs).fill("in.wav"), "-b", "16", "out.aiff", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: stderr },
    memoryBudget: { reserve(size: number) { live += size; return () => { live -= size; }; } }
  } satisfies CommandContext;
  const size = 88 + expected.length * channels * 2;
  expect(await createSoxCommand({ limits: { maxOutputBytes: size } }).execute(context)).toEqual({ exitCode: 0 });
  expect(live).toBe(0);
  expect(stderr).not.toHaveBeenCalled();
  const bytes = Buffer.from(await readFuseFile(fs, "/out.aiff"));
  expect(bytes.length).toBe(size);
  expect(bytes.toString("ascii", 0, 4)).toBe("FORM");
  expect(bytes.readUInt32BE(4)).toBe(bytes.length - 8);
  expect(bytes.toString("ascii", 8, 16)).toBe("AIFFCOMT");
  expect(bytes.readUInt32BE(16)).toBe(26);
  expect(bytes.readUInt16BE(20)).toBe(1);
  expect(bytes.readUInt32BE(22)).toBeGreaterThan(0);
  expect(bytes.subarray(26, 46).toString("hex")).toBe(comment);
  expect(bytes.toString("ascii", 46, 50)).toBe("COMM");
  expect(bytes.readUInt32BE(50)).toBe(18);
  expect(bytes.readUInt16BE(54)).toBe(channels);
  expect(bytes.readUInt32BE(56)).toBe(expected.length);
  expect(bytes.readUInt16BE(60)).toBe(16);
  expect(bytes.subarray(62, 72).toString("hex")).toBe("400bfa00000000000000");
  expect(bytes.toString("ascii", 72, 76)).toBe("SSND");
  expect(bytes.readUInt32BE(76)).toBe(8 + expected.length * channels * 2);
  expect(bytes.subarray(80, 88)).toEqual(Buffer.alloc(8));
  expect(Array.from({ length: expected.length * channels }, (_, i) => bytes.readInt16BE(88 + i * 2)))
    .toEqual(expected.flatMap(n => Array<number>(channels).fill(n)));
  expect(await createSoxCommand({ limits: { maxOutputBytes: size - 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/out.aiff")).toEqual(new Uint8Array(bytes));
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  expect(live).toBe(0);
});

it.each([8, 16, 24, 32])("admits the default COMT and PCM%d padding before allocating", bits => {
  const reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  onTestFinished(() => memory.release());
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.5)] };
  const size = 88 + bits / 8 + (bits / 8) % 2;
  expect(() => writeFormat(pcm, { type: "aiff" }, {}, bits, false, memory, size - 1, () => {}))
    .toThrow("Output byte limit exceeded");
  expect(reserve).not.toHaveBeenCalled();
  const bytes = writeFormat(pcm, { type: "aiff" }, {}, bits, false, memory, size, () => {});
  expect(bytes).toHaveLength(size);
  expect(aiffAst().parse(bytes).tracks[0]!.decodedAudio!.channelData[0]).toEqual(Float64Array.of(.5));
});

it.each(["", "supplied comment"])("does not add a default over an inherited comment %j", comment => {
  const memory = new AudioMemory();
  const bytes = Buffer.from(writeFormat({ sampleRate: 8000, channels: [Float64Array.of(.5)] },
    { type: "aiff" }, { comment }, 16, false, memory, 1000, () => {}));
  expect(bytes.includes(Buffer.from("COMT"))).toBe(false);
  expect(bytes.includes(Buffer.from("Processed by SoX"))).toBe(false);
  expect(aiffAst().parse(bytes).metadata.comment).toBe(comment || undefined);
});

it("charges the COMT copy before allocating and releases memory if the copy is denied", () => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.5)] };
  const reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  expect(() => writeFormat(pcm, { type: "aiff" }, {}, 16, false, memory, 90, work => {
    if (work === 90) throw new Error("work exhausted");
  })).toThrow("work exhausted");
  expect(reserve).not.toHaveBeenCalled();
  let live = 0;
  const bounded = new AudioMemory({ reserve(size) {
    // Admit encoder scratch and its output; deny the additional annotated copy.
    if (live + size > 5 * (65536 + 16)) throw new Error("memory exhausted");
    live += size;
    return () => { live -= size; };
  } });
  try {
    expect(() => writeFormat(pcm, { type: "aiff" }, {}, 16, false, bounded, 90, () => {}))
      .toThrow("memory exhausted");
  } finally { bounded.release(); }
  expect(live).toBe(0);
});

it("keeps the shared AIFF serializer free of the SoX default", () => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.5)] });
  const bytes = aiffAst().serialize(wavAst().parse(input));
  expect(Buffer.from(bytes).toString("ascii", 12, 16)).toBe("COMM");
});
