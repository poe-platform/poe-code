import { expect, it, onTestFinished } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import {
  createMemoryFuseFileSystem,
  readFuseDirectory,
  readFuseFile,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./restart-tail-reference.json" with { type: "json" };

it.each(reference.cases)("preserves recorded restart filenames and full PCM: $name", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(reference.inputHex, "hex");
  await writeFuseFile(fs, "/input.wav", input);
  const stdout: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes) => { stdout.push(bytes.slice()); } },
    // Unapplied-pad warning parity is independent of the missing output audio.
    stderr: { write: async () => {} }
  } satisfies CommandContext);
  expect(result.exitCode).toBe(0);
  expect(stdout).toEqual([]);
  expect(Buffer.from(await readFuseFile(fs, "/input.wav"))).toEqual(input);
  const names = (await readFuseDirectory(fs, "/"))
    .map((entry) => new TextDecoder().decode(entry.name))
    .filter((name) => name !== "input.wav").sort();
  expect(names).toEqual(Object.keys(fixture.outputs).sort());
  for (const [name, hex] of Object.entries(fixture.outputs)) {
    expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(hex);
  }
});

it.each([
  { limits: { maxFiles: 1 }, error: "Output file limit exceeded" },
  { limits: { maxOutputBytes: 1151 }, error: "Output byte limit exceeded" },
  { limits: { maxWorkSamples: 7046 }, error: "Audio work limit exceeded" },
  { limits: { maxSamples: 777 }, error: "Audio sample limit exceeded" },
  // Four copies produce 1024 samples in clip01 and 40 in the restarted tail.
  { limits: { maxSamples: 1063 }, repeat: "3", error: "Audio sample limit exceeded" },
  { limits: { maxSamples: 1064 }, repeat: "3", error: undefined },
  { limits: { maxFiles: 2, maxOutputBytes: 1152, maxWorkSamples: 7047, maxSamples: 778 }, error: undefined }
] satisfies { limits: Partial<SoxLimits>; repeat?: string; error: string | undefined }[])(
  "admits the complete restarted output before replacing destinations: $limits",
  async ({ limits, error, ...options }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const fixture = reference.cases.find((entry) => entry.name === "pad-trim-repeat/split")!;
    const args = [...fixture.args];
    const repeat = "repeat" in options ? options.repeat : "1";
    args[args.indexOf("repeat") + 1] = repeat;
    await writeFuseFile(fs, "/input.wav", Buffer.from(reference.inputHex, "hex"));
    const names = ["clip01.wav", "clip02.wav", "clip03.wav", "keep.wav"];
    for (const name of names) await writeFuseFile(fs, "/" + name, new TextEncoder().encode("sentinel:" + name));
    const stderr: Uint8Array[] = [];
    const stdout: Uint8Array[] = [];
    const result = await createSoxCommand({ limits }).execute({
      command: "sox", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { write: async (bytes) => { stdout.push(bytes.slice()); } },
      stderr: { write: async (bytes) => { stderr.push(bytes.slice()); } }
    } satisfies CommandContext);
    expect(result.exitCode).toBe(error ? 1 : 0);
    expect(stdout).toEqual([]);
    if (error) expect(Buffer.concat(stderr).toString()).toContain(error);
    for (const name of names) {
      const recorded = Object.entries(fixture.outputs).find(([output]) => output === name)?.[1];
      if (!error && recorded !== undefined && repeat === "3") {
        const pcm = decodePcm(await readFuseFile(fs, "/" + name));
        const native = decodePcm(Buffer.from(recorded, "hex"));
        expect(pcm.sampleRate).toBe(native.sampleRate);
        expect(pcm.channels).toEqual(native.channels.map((channel) => Float64Array.from([...channel, ...channel])));
        continue;
      }
      const expected = !error && recorded !== undefined
        ? recorded : Buffer.from("sentinel:" + name).toString("hex");
      expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(expected);
    }
    expect(Buffer.from(await readFuseFile(fs, "/input.wav")).toString("hex")).toBe(reference.inputHex);
  }
);
