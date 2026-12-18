import { afterAll, afterEach, expect, it, vi } from "vitest";
import { wavAst } from "@poe-code/mp4-ast";
import * as audio from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { parseArguments } from "./probe.js";

vi.hoisted(() => vi.resetModules());
vi.mock("@poe-code/audio-ast", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/audio-ast")>();
  return { ...actual, parseAudio: vi.fn(actual.parseAudio), probeWavSource: vi.fn(actual.probeWavSource) };
});
afterAll(() => {
  vi.doUnmock("@poe-code/audio-ast");
  vi.resetModules();
});

// Header-only PCM WAV: RIFF/fmt/data, mono, 8 kHz, 16 bits, no samples.
const header = Uint8Array.from([
  82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69,
  102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0,
  64, 31, 0, 0, 128, 62, 0, 0, 2, 0, 16, 0,
  100, 97, 116, 97, 0, 0, 0, 0
]);
// Recorded ffprobe 4.0.2-static, both -find_stream_info and -nofind_stream_info:
// -show_entries stream=codec_name,sample_rate,channels,bits_per_sample:format=format_name,size
const reference = {
  streams: [{ codec_name: "pcm_s16le", sample_rate: "8000", channels: 1, bits_per_sample: 16 }],
  format: { format_name: "wav", size: "44" }
};
const fields = "stream=codec_name,sample_rate,channels,bits_per_sample:format=format_name,size";
afterEach(() => vi.clearAllMocks());

for (const [flags, enabled] of [
  [[], true], [["-find_stream_info"], true], [["-nofind_stream_info"], false],
  [["-nofind_stream_info", "-find_stream_info"], true],
  [["-find_stream_info", "-nofind_stream_info"], false]
] as const) {
  it(`parses ${flags.join(" ") || "default stream discovery"}`, () => {
    expect(parseArguments([...flags, "tiny"]).findStreamInfo).toBe(enabled);
  });

  it(`honors ${flags.join(" ") || "default stream discovery"} on retained input`, async () => {
    const enrich = vi.mocked(audio.probeWavSource);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/tiny.wav", header);
    const reads = vi.spyOn(fs, "read"), close = vi.spyOn(fs, "release");
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([...flags, "-show_entries", fields, "-of", "json", "/tiny.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield await Promise.reject(new Error("Unexpected stdin read")); } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output)).toMatchObject(reference);
    expect(enrich).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(close).toHaveBeenCalled();
    // The disabled path does not read any audio payload (there is none).
    expect(reads.mock.calls.every(([, , offset, length]) => Number(offset) + length <= header.length)).toBe(true);
  });
}

for (const mode of ["stdin", "inline", "sync"] as const) {
  it(`skips optional audio enrichment for ${mode}`, async () => {
    const enrich = vi.mocked(audio.parseAudio), retained = vi.mocked(audio.probeWavSource);
    const filename = mode === "inline" ? `data:audio/wav;base64,${Buffer.from(header).toString("base64")}` : "-";
    const args = ["-nofind_stream_info", "-show_entries", fields, "-of", "json", filename];
    let output = "", diagnostic = "";
    if (mode === "sync") output = evalSyncFfprobe(header, args)!;
    else {
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield header; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
    }
    expect(JSON.parse(output).streams).toEqual(reference.streams);
    expect(enrich).not.toHaveBeenCalled();
    expect(retained).not.toHaveBeenCalled();
  });
}

for (const enabled of [false, true]) {
  it(`gates enrichment of a custom header reader with tags (${enabled})`, async () => {
    const plugin = wavAst();
    const enrich = vi.mocked(audio.probeWavSource);
    const probeMetadata = vi.fn(async (...args: Parameters<NonNullable<typeof plugin.probeMetadata>>) => {
      const result = await plugin.probeMetadata!(...args);
      return { ...result, format: { ...result.format, tags: { title: "header tag" } } };
    });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/tiny.wav", header);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ asts: [{ ...plugin, probeMetadata }] }).execute({
      command: "ffprobe", ...createCommandArguments([enabled ? "-find_stream_info" : "-nofind_stream_info",
        "-f", "wav", "-show_entries", fields, "-of", "json", "/tiny.wav"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output)).toMatchObject(reference);
    expect(probeMetadata).toHaveBeenCalledTimes(1);
    expect(enrich).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });
}
