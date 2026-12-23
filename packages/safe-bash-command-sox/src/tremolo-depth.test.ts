import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createSoxCommand } from "./index.js";

// Recorded SoX 14.4.2 PCM32 output for 17 mono samples of +0.25 at 11025 Hz:
// sox -D in.wav -b 32 out.wav tremolo 2756.25 [depth]
// tremolo.c formats 100-depth/2 with %g before passing the offset to synth.
it.each([
  { depth: ["33.333333333"], cycle: [536870912, 447392248, 357913583, 447392248] },
  { depth: ["33.3334"], cycle: [536870912, 447392248, 357913583, 447392248] },
  { depth: ["40"], cycle: [536870912, 429496730, 322122547, 429496730] },
  { depth: [], cycle: [536870912, 429496730, 322122547, 429496730] },
  { depth: ["100"], cycle: [536870912, 268435456, 0, 268435456] }
])("matches native derived offset precision for depth $depth", async ({ depth, cycle }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 11025, channels: [new Float64Array(17).fill(.25)] }, { bitsPerSample: 32 });
  await writeFuseFile(fs, "/in.wav", input);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: ["-D", "in.wav", "-b", "32", "out.wav", "tremolo", "2756.25", ...depth],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  });
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  expect(pcm.sampleRate).toBe(11025);
  expect(pcm.channels).toEqual([
    Float64Array.from({ length: 17 }, (_, frame) => cycle[frame % 4]! / 2 ** 31)
  ]);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
});
