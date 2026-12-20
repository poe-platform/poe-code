import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { remixMatrix } from "./selection.js";

// Recorded sample expectations from SoX 14.4.2 remix.c arithmetic.
it.each([
  { selection: "2", expected: [-12, -24, -36] },
  { selection: "1,2", expected: [-4, -8, -12] },
  { selection: "2v0.5", expected: [-6, -12, -18] }
])("ignores the final comma in $selection without changing samples", async ({ selection, expected }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000,
    channels: [[4, 8, 12], [-12, -24, -36]].map(samples =>
      Float64Array.from(samples, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  for (const spec of [selection, selection + ","]) {
    const stderr: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox", args: ["/in.wav", "/out.wav", "remix", spec],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { write: async () => {} },
      stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
    } satisfies CommandContext);
    expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
    expect(Buffer.concat(stderr).toString()).toBe("");
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    expect(pcm.sampleRate).toBe(8000);
    expect(pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)))
      .toEqual([expected]);
  }
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
});

it.each([
  { args: ["-2,"], expected: [0.5, 0.5] },
  { args: ["2-,"], expected: [0, 1] },
  { args: ["2,,"], expected: [0.5, 0.5] },
  { args: ["2,,1,"], expected: [2 / 3, 1 / 3] },
  { args: [",2,"], expected: [0.5, 0.5] },
  { args: ["-m", "1,2,"], expected: [1, 1] },
  { args: ["-a", "1,2v0.5,"], expected: [0.5, 0.5] },
  { args: ["-p", "1,2,"], expected: [1 / Math.sqrt(2), 1 / Math.sqrt(2)] }
])("preserves ranges, internal selections and gains for $args", ({ args, expected }) => {
  expect(remixMatrix(2, args, outputs => expect(outputs).toBe(1))).toEqual([expected]);
});
