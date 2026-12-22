import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import {
  createMemoryFuseFileSystem,
  readFuseFile,
  resolveFusePath,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { trimAudio } from "./selection.js";
import { processAudio } from "./process.js";
import reference from "./trim-eof-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded trim EOF diagnostics and PCM: $name", async (fixture) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(fixture.input, "hex");
  await writeFuseFile(fs, "/input.wav", input);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    args: fixture.args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout.push(bytes.slice()); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } as unknown as CommandContext);
  expect(result.exitCode).toBe(0);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
  expect(Buffer.from(await readFuseFile(fs, "/input.wav")).toString("hex")).toBe(fixture.input);
  const directory = await resolveFusePath(fs, "/");
  const handle = await fs.opendir(directory.ino);
  const page = await fs.readdir(directory.ino, handle, 0n, 100);
  await fs.releasedir(directory.ino, handle);
  expect(page.entries.map((entry) => new TextDecoder().decode(entry.name))
    .filter((name) => name.startsWith("clip")).sort()).toEqual(Object.keys(fixture.outputs).sort());
  for (const [name, hex] of Object.entries(fixture.outputs)) {
    expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(hex);
  }
});

it.each([1, 2])("counts starts and stops at EOF for %i channels", (channels) => {
  for (const { frames, unreached } of [
    { frames: 0, unreached: 2 },
    { frames: 1, unreached: 2 },
    { frames: 2, unreached: 1 },
    { frames: 3, unreached: 0 }
  ]) {
    const pcm = {
      sampleRate: 8000,
      channels: Array.from({ length: channels }, (_, channel) =>
        Float64Array.from({ length: frames }, (_, frame) => (frame * channels + channel + 1) / 32768))
    };
    const result = trimAudio(pcm, ["1s", "2s"]);
    expect(result.unreached).toBe(unreached);
    expect(result.consumed).toBe(frames);
    expect(result.pcm.channels).toEqual(pcm.channels.map((channel) => channel.slice(1, 3)));
  }
});

// The second restart sees two frames for a five-frame input and three for six.
it.each([1, 2])("preserves restart EOF controls for %i channels", (channels) => {
  for (const frames of [5, 6]) {
    const input = encodeWav({
      sampleRate: 8000,
      channels: Array.from({ length: channels }, (_, channel) =>
        Float64Array.from({ length: frames }, (_, frame) => (frame * channels + channel + 1) / 32768))
    });
    const first = Buffer.alloc(2 * channels * 2);
    const last = Buffer.alloc((frames - 4) * channels * 2);
    for (let sample = 0; sample < first.length / 2; sample++)
      first.writeInt16LE(channels + sample + 1, sample * 2);
    for (let sample = 0; sample < last.length / 2; sample++)
      last.writeInt16LE(4 * channels + sample + 1, sample * 2);
    for (const split of [false, true]) {
      const result = processAudio(
        [input],
        ["trim", "1s", "2s", ...(split ? [":", "newfile"] : []), ":", "restart"],
        { type: "raw", bits: 16, encoding: "signed-integer", endian: "le" },
        { maxSamples: 100 }
      );
      expect(result.stderr).toBe(frames === 5
        ? "sox WARN trim: Last 1 position(s) not reached (audio shorter than expected).\n" : "");
      expect(result.outputs.map((bytes) => Buffer.from(bytes))).toEqual(
        split ? [first, last] : [Buffer.concat([first, last])]
      );
    }
  }
});
