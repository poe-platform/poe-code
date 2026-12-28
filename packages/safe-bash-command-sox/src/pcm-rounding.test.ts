import { expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { aiffAst } from "@poe-code/mp4-ast";
import { processAudio } from "./process.js";
import { writeFormat } from "./formats.js";
import { AudioMemory } from "./memory.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

// Recorded SoX 14.4.2 -D PCM32 narrowing: offsets around each half step
// produce [i, i, i + 1, i + 1, i + 1], including negative samples.
const rounded = [-3, -3, -2, -2, -2, -1, -1, 0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 3, 3, 3];

it.each([8, 16])("rounds signed PCM%d half steps toward positive infinity", (bits) => {
  const step = 2 ** (32 - bits), scale = 2 ** (bits - 1);
  const samples = [-3, -1, 0, 2].flatMap(i =>
    [0, step / 2 - 1, step / 2, step / 2 + 1, step - 1].map(d => i * step + d));
  samples.push(-(2 ** 31), -(2 ** 31) + 1, 2 ** 31 - 1);
  const input = encodeWav({
    sampleRate: 8000, channels: [Float64Array.from(samples, sample => sample / 2 ** 31)]
  }, { bitsPerSample: 32 });
  const expected = [...rounded, -scale, -scale, scale - 1];
  for (const type of ["raw", "aiff", "wav"]) {
    for (const endian of type === "raw" ? ["le", "be"] as const : ["le"] as const) {
      const { outputs } = processAudio([input], [], { type, bits, endian }, { maxSamples: 100 });
      const bytes = outputs[0]!;
      if (type === "raw") {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect(Array.from({ length: samples.length }, (_, i) => bits === 8
          ? view.getInt8(i) : view.getInt16(i * 2, endian === "le")), `${type} ${endian}`).toEqual(expected);
      } else {
        const channel = type === "wav" ? decodePcm(bytes).channels[0]!
          : aiffAst().parse(bytes).tracks[0]!.decodedAudio!.channelData[0]!;
        expect(Array.from(channel, sample => sample * scale), type).toEqual(expected);
      }
    }
  }
});

it.each(["raw", "aiff"])("admits %s headers and payload before allocating output", (type) => {
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.5)] }, {
    bitsPerSample: 32, tags: { title: "é🎵" }
  });
  // AIFF: 88 fixed bytes including COMT + NAME (8 + 6 UTF-8 bytes) + sample + pad.
  const size = type === "raw" ? 1 : 104;
  expect(() => processAudio([input], [], { type, bits: 8 }, {
    maxSamples: 100, maxOutputBytes: size - 1
  })).toThrow("Output byte limit exceeded");
  expect(processAudio([input], [], { type, bits: 8 }, {
    maxSamples: 100, maxOutputBytes: size
  }).outputs[0]).toHaveLength(size);
});

it("rejects AIFF metadata beyond the output cap before reserving encoding storage", () => {
  const reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  // Empty payload still needs the complete AIFF header and padded metadata chunk.
  expect(() => writeFormat({ sampleRate: 8000, channels: [new Float64Array(0)] },
    { type: "aiff" }, { title: "é🎵" }, 8, false, memory, 67, () => {}))
    .toThrow("Output byte limit exceeded");
  expect(reserve).not.toHaveBeenCalled();
});

it.each(["aif", "aifc"])("narrows both stereo channels for the %s alias", type => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(-1.5 / 32768), Float64Array.of(.5 / 32768)] };
  const memory = new AudioMemory();
  const bytes = writeFormat(pcm, { type }, {}, 16, false, memory, type === "aifc" ? 76 : 92, () => {});
  const audio = aiffAst().parse(bytes).tracks[0]!.decodedAudio!;
  expect(audio.channelData.map(channel => Array.from(channel, sample => sample * 32768)))
    .toEqual([[-1], [1]]);
});

it.each(["raw", "aiff"])("preserves work and cancellation bounds for %s narrowing", type => {
  const pcm = { sampleRate: 8000, channels: [Float64Array.of(.5 / 32768)] };
  const reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  const reason = new Error("work exhausted or cancelled");
  const charge = vi.fn(() => { throw reason; });
  expect(() => writeFormat(pcm, { type }, {}, 16, false, memory, 100, charge)).toThrow(reason);
  expect(charge).toHaveBeenCalledWith(1);
  expect(reserve).not.toHaveBeenCalled();
  expect(pcm.channels[0]![0]).toBe(.5 / 32768);
});

it.each(["raw", "aiff"])("runs -D %s narrowing through the command and preserves rejected output", async type => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8000, channels: [Float64Array.of(.5 / 32768)] }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/input.wav", input);
  const stderr: Uint8Array[] = [];
  const context = {
    command: "sox",
    args: ["-D", "input.wav", "-t", type, "-b", "16", "-L", "-e", "signed-integer", "output"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes); } }
  } satisfies CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  const output = await readFuseFile(fs, "/output");
  expect(type === "raw" ? Array.from(output)
    : Array.from(aiffAst().parse(output).tracks[0]!.decodedAudio!.channelData[0]!, sample => sample * 32768))
    .toEqual(type === "raw" ? [1, 0] : [1]);
  expect(stderr).toEqual([]);
  expect(await createSoxCommand({ limits: { maxOutputBytes: output.length - 1 } }).execute(context))
    .toEqual({ exitCode: 1 });
  expect(await readFuseFile(fs, "/output")).toEqual(output);
  expect(await readFuseFile(fs, "/input.wav")).toEqual(input);
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
});
