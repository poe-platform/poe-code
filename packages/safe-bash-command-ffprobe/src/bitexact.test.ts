import { parseAudio, encodeWav } from "@poe-code/audio-ast";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeResult, getDefaultMediaRegistry } from "./media.js";

async function run(bytes: Uint8Array, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  let stdout = "", stderr = "";
  const stdin = vi.fn();
  const onMetrics = vi.fn();
  try {
    const result = await createFfprobeCommand({ onMetrics, limits: { maxInputBytes: Math.max(1, bytes.length), maxFrames: 0 } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { stdin(); yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(stdin).not.toHaveBeenCalled();
    return { ...result, stdout, stderr, metrics: onMetrics.mock.calls[0]?.[0] };
  } finally { await fs.destroy(); }
}

const raw = ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "1x1"];

// FFmpeg n7.1 fftools/ffprobe.c: long names are skipped; numeric profiles
// are printed as strings; unknown profiles keep the writer's optional policy.
it("omits only descriptive names from a one-packet rawvideo report", async () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const args = [...raw, "-show_streams", "-show_format", "-of", "json", "/input"];
  const normal = await run(bytes, args);
  const exact = await run(bytes, ["-bitexact", ...args]);
  expect(normal.exitCode, normal.stderr).toBe(0);
  expect(exact.exitCode, exact.stderr).toBe(0);
  const expected = JSON.parse(normal.stdout);
  expect(expected.streams[0]).toMatchObject({ index: 0, codec_name: "rawvideo", width: 1, height: 1, codec_long_name: "raw video" });
  expect(expected.format.format_long_name).toBe("raw video");
  delete expected.streams[0].codec_long_name;
  delete expected.format.format_long_name;
  expect(JSON.parse(exact.stdout)).toEqual(expected);
  expect(exact.metrics).toMatchObject({ currentMemoryBytes: 0, decodedFrames: 0, peakMemoryBytes: normal.metrics.peakMemoryBytes });
  expect(evalSyncFfprobe(undefined, ["-bitexact", ...args], () => bytes)).toBe(exact.stdout);
  expect(evalSyncFfprobe(undefined, ["-bitexact", "-nobitexact", ...args], () => bytes)).toBe(normal.stdout);
});

it.each(["json", "default=nw=1"])("omits explicitly selected long names with %s", async writer => {
  const args = ["-bitexact", ...raw, "-show_optional_fields", "always", "-show_entries",
    "stream=codec_name,codec_long_name:format=format_name,format_long_name", "-of", writer, "/input"];
  const result = await run(Uint8Array.of(1, 2, 3), args);
  expect(result.exitCode, result.stderr).toBe(0);
  if (writer === "json") expect(JSON.parse(result.stdout)).toEqual({ programs: [], stream_groups: [], streams: [{ codec_name: "rawvideo" }], format: { format_name: "rawvideo" } });
  else expect(result.stdout).toBe("codec_name=rawvideo\nformat_name=rawvideo\n");
});

it.each([
  ["./fixtures/mp4-ast/h264-b-frames.mp4", "h264", "High", "100"],
  ["./fixtures/safe-bash-command-audio/tone.m4a", "aac", "LC", "1"]
])("prints numeric profiles for %s", async (fixture, codec, profile, numeric) => {
  const bytes = readFileSync(new URL(fixture!, import.meta.url));
  const args = ["-show_entries", "stream=codec_name,profile", "-of", "json", "/input"];
  const normal = await run(bytes, args);
  expect(normal.exitCode, normal.stderr).toBe(0);
  expect(JSON.parse(normal.stdout).streams).toEqual([{ codec_name: codec, profile }]);
  const exact = await run(bytes, ["-bitexact", ...args]);
  expect(exact.exitCode, exact.stderr).toBe(0);
  expect(JSON.parse(exact.stdout).streams).toEqual([{ codec_name: codec, profile: numeric }]);
});

it("keeps unknown profiles optional", () => {
  for (const [mode, expected] of [["auto", {}], ["always", { profile: "unknown" }]] as const) {
    const output = evalSyncFfprobe(Uint8Array.of(1, 2, 3), ["-bitexact", ...raw,
      "-show_entries", "stream=profile", "-show_optional_fields", mode, "-of", "json", "-"]);
    expect(output).toBeDefined();
    expect(JSON.parse(output!).streams).toEqual([expected]);
  }
});

it("applies bitexact to retained Ogg audio reports", async () => {
  const bytes = readFileSync(new URL("./fixtures/safe-bash-command-audio/tone.ogg", import.meta.url));
  const args = ["-bitexact", "-show_entries", "stream=codec_name,codec_long_name:format=format_name,format_long_name", "-of", "json", "/input"];
  const result = await run(bytes, args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ programs: [], stream_groups: [], streams: [{ codec_name: "vorbis" }], format: { format_name: "ogg" } });
  expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(result.stdout);
});

it.each([
  ["-show_program_version"], ["-show_library_versions"], ["-show_versions"],
  ["-show_entries", "program_version=version"], ["-show_entries", "library_version=name"]
])("rejects version report %j before reading input", async (...report) => {
  const args = ["-bitexact", ...report, "-of", "json", "-"];
  const result = await run(new Uint8Array(), args);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("-bitexact and -show_program_version or -show_library_versions options are incompatible");
  const read = vi.fn();
  expect(evalSyncFfprobe(undefined, args, read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it("honors the SDK formatter option for qualified audio without changing the input", () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(4)] });
  const audio = parseAudio(bytes);
  const probe = getDefaultMediaRegistry().registry.detect(bytes, "/input.wav")!.probe(bytes, { filename: "/input.wav" });
  const options = { printFormat: "json", showFormat: true, showStreams: true,
    showPackets: false, showFrames: false, showChapters: false, showPrograms: false };
  const audioInput = { audio, size: bytes.length, args: ["-show_streams", "-show_format", "-of", "json", "/input.wav"] };
  const normal = JSON.parse(formatFfprobeResult(probe, options, audioInput));
  expect(normal.streams[0]).toHaveProperty("codec_long_name");
  const exact = JSON.parse(formatFfprobeResult(probe, { ...options, bitexact: true }, audioInput));
  delete normal.streams[0].codec_long_name;
  delete normal.format.format_long_name;
  expect(exact).toEqual(normal);
  expect(probe.format.format_long_name).toBe("WAV / WAVE (Waveform Audio)");
});
