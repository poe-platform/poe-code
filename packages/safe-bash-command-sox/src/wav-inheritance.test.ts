import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav, probeAudio, type WavOptions } from "@poe-code/audio-ast";
import {
  createMemoryFuseFileSystem,
  readFuseFile,
  resolveFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

const pcm = { sampleRate: 8000, channels: [new Float64Array([0, 0.25, -0.5, 0.125])] };
const tags = { title: "Recording", artist: "Artist", comment: "Keep this" };

// SoX's -b/-e contract inherits supported input encoding attributes; comments
// come from the first input (sox.1 and sox.c, set_combiner_and_output_encoding_parameters).
it.each<WavOptions>([
  { bitsPerSample: 8 },
  { bitsPerSample: 16 },
  { bitsPerSample: 24 },
  { bitsPerSample: 32 },
  { bitsPerSample: 32, float: true },
  { bitsPerSample: 64, float: true }
])("preserves WAV tags and encoding through effects: %j", (format) => {
  const input = encodeWav(pcm, { ...format, tags });
  const before = input.slice();
  const result = processAudio([input], ["reverse"], {}, { maxSamples: 100 });
  expect(result.stderr).toBe("");
  const metadata = probeAudio(result.outputs[0]!);
  expect(metadata.tags).toEqual(tags);
  expect(metadata.streams[0]).toMatchObject({
    bitsPerSample: format.bitsPerSample,
    codec: format.float ? "pcm_float" : "pcm",
    samples: 4
  });
  expect(decodePcm(result.outputs[0]!).channels[0]).toEqual(pcm.channels[0]!.slice().reverse());
  expect(input).toEqual(before);
});

it("inherits the first input's tags and precision when joining recordings", () => {
  const first = encodeWav(pcm, { bitsPerSample: 24, tags });
  const second = encodeWav(pcm, { tags: { title: "Second" } });
  const result = processAudio([first, second], [], {}, { maxSamples: 100 });
  expect(probeAudio(result.outputs[0]!)).toMatchObject({
    tags,
    streams: [{ bitsPerSample: 24, samples: 8 }]
  });
});

it.each([{ bits: 16 }, { bits: 32, encoding: "floating-point" }, { encoding: "unsigned-integer" }])(
  "honors explicit output format while retaining tags: %j",
  (output) => {
    const input = encodeWav(pcm, { bitsPerSample: 24, tags });
    const result = processAudio([input], [], output, { maxSamples: 100 });
    expect(probeAudio(result.outputs[0]!)).toMatchObject({
      tags,
      streams: [
        {
          bitsPerSample: output.bits ?? 8,
          codec: output.encoding === "floating-point" ? "pcm_float" : "pcm"
        }
      ]
    });
  }
);

it("converts through the command entry point and includes retained tags in output limits", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav(pcm, { bitsPerSample: 24, tags });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const context = {
    args: ["in.wav", "out.wav"],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    }
  } as unknown as CommandContext;
  expect(await createSoxCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stderr).toEqual([]);
  expect(probeAudio(await readFuseFile(fs, "/out.wav"))).toMatchObject({
    tags,
    streams: [{ bitsPerSample: 24 }]
  });
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  const result = await createSoxCommand({ limits: { maxOutputBytes: input.length - 1 } }).execute({
    ...context,
    args: ["in.wav", "limited.wav"]
  });
  expect(result.exitCode).toBe(1);
  expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
  await expect(resolveFusePath(fs, "/limited.wav")).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps explicit integer conversion of floating-point input and null synthesis defaults", () => {
  const input = encodeWav(pcm, { bitsPerSample: 64, float: true });
  const converted = processAudio([input], [], { bits: 16 }, { maxSamples: 100 });
  expect(probeAudio(converted.outputs[0]!).streams[0]).toMatchObject({ bitsPerSample: 16, codec: "pcm" });
  const generated = processAudio(
    [],
    ["synth", "0.001", "sine", "440"],
    { rate: 8000 },
    { maxSamples: 100 }
  );
  expect(probeAudio(generated.outputs[0]!)).toMatchObject({
    tags: {},
    streams: [{ bitsPerSample: 16, samples: 8 }]
  });
  expect(() =>
    processAudio([input], [], { bits: 16, encoding: "floating-point" }, { maxSamples: 100 })
  ).toThrow("Unsupported WAV precision");
});
