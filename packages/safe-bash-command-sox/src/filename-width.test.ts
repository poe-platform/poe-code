import { expect, it, onTestFinished } from "vitest";
import { decodePcm } from "@poe-code/audio-ast";
import {
  createMemoryFuseFileSystem,
  readFuseFile,
  resolveFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import { outputFilename } from "./combine.js";
import reference from "./filename-width-reference.json" with { type: "json" };

async function run(
  fixture: typeof reference.cases[number],
  filename: string,
  limits: Partial<SoxLimits> = {}
) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(fixture.inputs))
    await writeFuseFile(fs, "/" + name, Buffer.from(hex!, "hex"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args: ["-D", ...Object.keys(fixture.inputs).map(name => "/" + name),
      "-b", "32", "-e", "signed-integer", filename,
      "trim", "0", "4s", ":", "newfile", ":", "restart"],
    cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  for (const [name, hex] of Object.entries(fixture.inputs))
    expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(hex);
  const directory = await resolveFusePath(fs, "/");
  const handle = await fs.opendir(directory.ino);
  const page = await fs.readdir(directory.ino, handle, 0n, 100);
  await fs.releasedir(directory.ino, handle);
  const names = page.entries.map(entry => new TextDecoder().decode(entry.name))
    .filter(name => name.startsWith("clip")).sort();
  return { ...result, fs, names, stderr: Buffer.concat(stderr).toString() };
}

it.each(reference.cases)("matches recorded split names and PCM at EOF: $name", async fixture => {
  for (const [filename, names] of Object.entries(fixture.filenames)) {
    const result = await run(fixture, filename);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe(fixture.stderr);
    expect(result.names).toEqual(names);
    for (const [index, name] of names.entries()) {
      const pcm = decodePcm(await readFuseFile(result.fs, "/" + name));
      const expected = fixture.outputs[index]!;
      expect(pcm.sampleRate).toBe(8000);
      expect(pcm.channels).toHaveLength(expected.channels);
      for (const [channel, samples] of pcm.channels.entries())
        expect(Array.from(samples, sample => sample * 2 ** 31)).toEqual(
          expected.samples.filter((_, i) => i % expected.channels === channel)
        );
    }
  }
});

it.each([
  ["clip%n.wav", "clip01.wav"],
  ["clip%1n.wav", "clip1.wav"],
  ["clip%2n.wav", "clip01.wav"],
  ["clip%4n.wav", "clip0001.wav"],
  ["clip%9n.wav", "clip000000001.wav"],
  ["clip.wav", "clip001.wav"],
  ["clip%0n.wav", "clip0n001.wav"],
  ["clip%02n.wav", "clip02n001.wav"],
  ["clip%12n.wav", "clip2n001.wav"],
  ["clip%02n-%2n.wav", "clip02n-01.wav"]
])("preserves SoX filename escapes: %s", (input, expected) => {
  expect(outputFilename(input!, 1)).toBe(expected);
});

it("does not truncate a sequence number wider than its marker", () => {
  expect(outputFilename("clip%1n.wav", 123)).toBe("clip123.wav");
});

it.each<{ limits: Partial<SoxLimits>; error: string }>([
  { limits: { maxFiles: 3 }, error: "Output file limit exceeded" },
  { limits: { maxOutputBytes: 575 }, error: "Output byte limit exceeded" },
  { limits: { maxSamples: 63 }, error: "Audio sample limit exceeded" },
  { limits: { maxWorkSamples: 400 }, error: "Audio work limit exceeded" }
])("rejects cumulative split budgets before publishing: $limits", async ({ limits, error }) => {
  const result = await run(reference.cases[0]!, "/clip%02n.wav", limits);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.names).toEqual([]);
});
