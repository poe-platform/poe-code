import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { decodePcm, encodeWav, type WavOptions } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { processAudio } from "./process.js";

vi.mock("@poe-code/audio-ast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, encodeWav: vi.fn(actual.encodeWav) };
});
afterEach(() => vi.clearAllMocks());

it.each<{
  name: string;
  frames: number;
  channels: number;
  format: WavOptions;
  bytes: number;
}>([
  { name: "PCM16 mono", frames: 4, channels: 1, format: {}, bytes: 52 },
  { name: "PCM8 odd padding", frames: 1, channels: 1, format: { bitsPerSample: 8 }, bytes: 46 },
  { name: "PCM24 odd padding", frames: 1, channels: 1, format: { bitsPerSample: 24 }, bytes: 48 },
  { name: "PCM16 stereo", frames: 2, channels: 2, format: {}, bytes: 52 },
  { name: "PCM32", frames: 4, channels: 1, format: { bitsPerSample: 32 }, bytes: 60 },
  {
    name: "float32 fact chunk",
    frames: 4,
    channels: 1,
    format: { bitsPerSample: 32, float: true },
    bytes: 72
  },
  {
    name: "float64 fact chunk",
    frames: 4,
    channels: 1,
    format: { bitsPerSample: 64, float: true },
    bytes: 88
  },
  { name: "empty PCM", frames: 0, channels: 1, format: {}, bytes: 44 },
  {
    name: "UTF-8 tags and padding",
    frames: 4,
    channels: 1,
    format: { tags: { title: "é🎵" } },
    bytes: 80
  }
])("admits the exact $name size before encoding", ({ frames, channels, format, bytes }) => {
  const pcm = {
    sampleRate: 8,
    channels: Array.from({ length: channels }, () => new Float64Array(frames).fill(0.25))
  };
  const input = encodeWav(pcm, format);
  vi.mocked(encodeWav).mockClear();
  expect(() =>
    processAudio([input], [], {}, { maxSamples: 100, maxOutputBytes: bytes - 1 })
  ).toThrow("Output byte limit exceeded");
  expect(encodeWav).not.toHaveBeenCalled();
  const result = processAudio([input], [], {}, { maxSamples: 100, maxOutputBytes: bytes });
  expect(result.outputs[0]).toHaveLength(bytes);
  expect(decodePcm(result.outputs[0]!)).toEqual(pcm);
});

it("checks the remaining budget before encoding each output", () => {
  const input = encodeWav({ sampleRate: 8, channels: [new Float64Array(4)] });
  vi.mocked(encodeWav).mockClear();
  expect(() =>
    processAudio(
      [input],
      ["trim", "0", "2s", ":", "newfile", ":", "restart"],
      {},
      {
        maxSamples: 100,
        maxOutputBytes: 95
      }
    )
  ).toThrow("Output byte limit exceeded");
  expect(encodeWav).toHaveBeenCalledTimes(1);
  const result = processAudio(
    [input],
    ["trim", "0", "2s", ":", "newfile", ":", "restart"],
    {},
    {
      maxSamples: 100,
      maxOutputBytes: 96
    }
  );
  expect(result.outputs.map((bytes) => bytes.length)).toEqual([48, 48]);
});

it.each([1, 51, 52])(
  "enforces the command byte cap %s without publishing rejected output",
  async (maxOutputBytes) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(
      fs,
      "/in.wav",
      encodeWav({
        sampleRate: 8,
        channels: [new Float64Array([0.25, 0.5, -0.25, -0.5])]
      })
    );
    vi.mocked(encodeWav).mockClear();
    const stderr: Uint8Array[] = [];
    const result = await createSoxCommand({ limits: { maxOutputBytes } }).execute({
      args: ["in.wav", "out.wav"],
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
    if (maxOutputBytes < 52) {
      expect(result.exitCode).toBe(1);
      expect(Buffer.concat(stderr).toString()).toContain("Output byte limit exceeded");
      expect(encodeWav).not.toHaveBeenCalled();
      await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
    } else {
      expect(result.exitCode).toBe(0);
      expect(await readFuseFile(fs, "/out.wav")).toHaveLength(52);
    }
  }
);
