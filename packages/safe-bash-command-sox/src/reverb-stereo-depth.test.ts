import { createHash } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./reverb-stereo-depth-reference.json" with { type: "json" };

async function run(channels: number, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8000,
    channels: Array.from({ length: channels }, (_, c) => {
      const samples = new Float64Array(1024);
      samples[c * 11] = Math.floor(4096 / (c + 1)) / 32768;
      samples[257 + c * 7] = Math.floor(-2048 / (c + 1)) / 32768;
      return samples;
    })
  }, { bitsPerSample: 16 }));
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  const diagnostics = Buffer.concat(stderr).toString();
  expect(result.exitCode, diagnostics).toBe(0);
  const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
  return { pcm, stderr: diagnostics };
}

it.each(reference.cases)("preserves native PCM and reports ignored depth: $name", async (testCase) => {
  const { pcm, stderr } = await run(testCase.channels, testCase.args);
  expect(stderr).toBe(testCase.warning
    ? "sox WARN reverb: stereo-depth not applicable with >2 channels\n" : "");
  expect(pcm.sampleRate).toBe(8000);
  expect(pcm.channels).toHaveLength(testCase.outputChannels);
  expect(pcm.channels[0]).toHaveLength(1024);
  const samples = Buffer.alloc(1024 * pcm.channels.length * 2);
  for (let frame = 0; frame < 1024; frame++)
    for (let c = 0; c < pcm.channels.length; c++)
      samples.writeInt16LE(pcm.channels[c]![frame]! * 32768, (frame * pcm.channels.length + c) * 2);
  expect(createHash("sha256").update(samples).digest("hex")).toBe(testCase.pcmSha256);
  if (testCase.name === "ch3-half-depth")
    expect(testCase.pcmSha256).toBe(reference.cases.find(c => c.name === "ch3-depth0-control")!.pcmSha256);
  if (testCase.name === "ch1-output2-half-depth")
    expect(pcm.channels[0]).not.toEqual(pcm.channels[1]);
  if (testCase.name === "ch1-output2-depth0")
    expect(pcm.channels[0]).toEqual(pcm.channels[1]);
});

it.each([1, 2, 3, 4])("warns for default depth only above two channels: %i", async (channels) => {
  const { pcm, stderr } = await run(channels, ["-D", "in.wav", "-b", "16", "out.wav", "reverb"]);
  expect(stderr).toBe(channels > 2
    ? "sox WARN reverb: stereo-depth not applicable with >2 channels\n" : "");
  if (channels > 2) {
    const control = await run(channels, ["-D", "in.wav", "-b", "16", "out.wav", "reverb", "50", "50", "100", "0"]);
    expect(control.stderr).toBe("");
    expect(pcm).toEqual(control.pcm);
  }
});
