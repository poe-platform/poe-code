import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

it.each([
  { args: ["pad", "1"], channels: 1, frames: 8 },
  { args: ["pad", "0", "1"], channels: 1, frames: 8 },
  { args: ["pad", "0.5", "1"], channels: 2, frames: 12 },
  { args: ["pad", "0.0625", "0.0625"], channels: 2, frames: 2 }
])(
  "charges expanded interleaved samples before $args ($channels channels)",
  ({ args, channels, frames }) => {
    const samples = channels * frames;
    // Chain admission and the empty-input effect cost two units.
    expect(() =>
      processAudio(
        [],
        args,
        { rate: 8, channels },
        { maxSamples: samples, maxWorkSamples: samples + 1 }
      )
    ).toThrow("Audio work limit exceeded");

    const result = processAudio(
      [],
      args,
      { rate: 8, channels },
      {
        maxSamples: samples,
        // PCM32 extensible WAV serialization adds 80 + 4 * samples units.
        maxWorkSamples: 82 + 7 * samples
      }
    );
    expect(decodePcm(result.outputs[0]!).channels).toEqual(
      Array.from({ length: channels }, () => new Float64Array(frames))
    );
  }
);

it.each([
  { padding: ["0.0625", "0.0625"], expected: [0, 0.5, 0] },
  { padding: ["0.0625"], expected: [0, 0.5] },
  { padding: ["0", "0.0625"], expected: [0.5, 0] }
])(
  "checks separately rounded $padding against maxSamples before allocation",
  ({ padding, expected }) => {
    for (const channels of [1, 2]) {
      const input = encodeWav({
        sampleRate: 8,
        channels: Array.from({ length: channels }, () => Float64Array.of(0.5))
      });
      const samples = expected.length * channels;
      expect(() =>
        processAudio([input], ["pad", ...padding], {}, { maxSamples: samples - 1 })
      ).toThrow("Audio sample limit exceeded");

      const result = processAudio([input], ["pad", ...padding], {}, { maxSamples: samples });
      expect(decodePcm(result.outputs[0]!).channels).toEqual(
        Array.from({ length: channels }, () => Float64Array.from(expected))
      );
    }
  }
);

it("charges repeated padding cumulatively before the next allocation", () => {
  const args = ["pad", "1", "pad", "0", "1"];
  expect(() => processAudio([], args, { rate: 8 }, { maxSamples: 16, maxWorkSamples: 41 })).toThrow(
    "Audio work limit exceeded"
  );
  const result = processAudio([], args, { rate: 8 }, { maxSamples: 16, maxWorkSamples: 218 });
  expect(decodePcm(result.outputs[0]!).channels[0]).toEqual(new Float64Array(16));
});

it("retains source samples between leading and trailing silence with default work limits", () => {
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(0.25, -0.5)] });
  const result = processAudio([input], ["pad", "0.125", "0.25"], {}, { maxSamples: 5 });
  expect(decodePcm(result.outputs[0]!).channels[0]).toEqual(Float64Array.of(0, 0.25, -0.5, 0, 0));
});

it.each([1, 138])("executes null-input padding with work budget %s", async (maxWorkSamples) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits: { maxWorkSamples } }).execute({
    args: ["-r", "8", "-n", "out.wav", "pad", "1"],
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes);
      }
    }
  } as unknown as CommandContext);
  if (maxWorkSamples === 1) {
    expect(result.exitCode).toBe(1);
    expect(Buffer.concat(stderr).toString()).toContain("Audio work limit exceeded");
    await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
  } else {
    expect(result.exitCode).toBe(0);
    expect(stderr).toEqual([]);
    expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]).toEqual(new Float64Array(8));
  }
});
