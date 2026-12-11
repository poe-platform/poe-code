import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/core";
import { dirname } from "node:path";
import type { CommandContext } from "safe-bash-contracts";
import { createAudioCommands } from "./index.js";

async function virtual(name: string, args: string[], paths: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const path of paths) {
    await mkdirFusePath(fs, dirname(path), { recursive: true });
    await writeFuseFile(fs, path, readFileSync(path));
  }
  const stdout: Uint8Array[] = [],
    stderr: Uint8Array[] = [];
  const command = createAudioCommands().find((command) => command.name === name)!;
  const result = await command.execute({
    args,
    cwd: "/",
    env: {},
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: {
      write: async (bytes: Uint8Array) => {
        stdout.push(bytes.slice());
      }
    },
    stderr: {
      write: async (bytes: Uint8Array) => {
        stderr.push(bytes.slice());
      }
    },
    fs
  } as unknown as CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  return { stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), fs };
}

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const names = [
  "u8.wav",
  "s16.wav",
  "s24.wav",
  "f32.wav",
  "cbr.mp3",
  "vbr.mp3",
  "tone.flac",
  "tone.ogg",
  "tone.m4a"
];
const recorded = JSON.parse(readFileSync(fixture("ffprobe.json"), "utf8"));
it("filters Ogg stream fields without leaking stream tags", async () => {
  const path = fixture("tone.ogg");
  const result = await virtual(
    "ffprobe",
    ["-of", "json", "-show_entries", "stream=sample_rate", path],
    [path]
  );
  expect(JSON.parse(result.stdout.toString()).streams).toEqual([{ sample_rate: "48000" }]);
});
describe("encoded fixture stress corpus", () => {
  it.each(names)("rejects truncated container structures for %s", (name) => {
    const bytes = readFileSync(fixture(name));
    // FLAC inspection treats compressed frames as opaque; truncate its final
    // metadata block instead. MPEG frames and Ogg pages are structurally parsed.
    const end = name.endsWith(".flac")
      ? parseAudio(bytes).nodes.find((node) => node.type === "FRAMES")!.offset
      : bytes.length;
    for (const length of [0, 1, 3, 7, 10, end - 1]) {
      expect(() => parseAudio(bytes.subarray(0, length)), `${name}/${length}`).toThrow();
    }
  });
});
describe("recorded ffprobe differential", () => {
  it.each(names)("compares supported fields for %s", async (name) => {
    const path = fixture(name);
    const args = [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      path
    ];
    const expected = structuredClone(recorded[name]);
    expected.format.filename = path;
    const actual = JSON.parse((await virtual("ffprobe", args, [path])).stdout.toString());
    expect(actual.streams).toHaveLength(expected.streams.length);
    for (const [index, stream] of actual.streams.entries()) {
      for (const required of [
        "index",
        "codec_name",
        "codec_type",
        "sample_rate",
        "channels",
        "bits_per_sample",
        "duration"
      ]) {
        expect(stream).toHaveProperty(required);
      }
      for (const [key, value] of Object.entries(stream)) {
        expect(value, `${name} stream.${key}`).toEqual(expected.streams[index][key]);
      }
    }
    for (const required of [
      "filename",
      "nb_streams",
      "format_name",
      "duration",
      "size",
      "bit_rate"
    ]) {
      expect(actual.format).toHaveProperty(required);
    }
    for (const [key, value] of Object.entries(actual.format)) {
      expect(value, `${name} format.${key}`).toEqual(expected.format[key]);
    }
  });
});
