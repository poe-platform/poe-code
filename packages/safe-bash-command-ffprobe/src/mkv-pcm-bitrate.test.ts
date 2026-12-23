import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "../../mp4-ast/src/fixtures/mkv-pcm-bitrate.json" with { type: "json" };

// Recorded FFprobe 7.0.2: identical PCM16 payloads remuxed at three origins.
const args = ["-v", "error", "-of", "json", "-select_streams", "a", "-show_entries",
  "stream=index,codec_name,sample_rate,channels,bits_per_sample,start_time,bit_rate:packet=pts,duration,size"];

async function probe(input: Uint8Array, extra: string[] = [], limits: MediaResourceLimits = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", input);
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits }).execute({
    command: "ffprobe", ...createCommandArguments([...args, ...extra, "/in.mkv"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

for (const fixture of fixtures) {
  const bytes = gunzipSync(Buffer.from(fixture.gzip, "base64"));
  it(`keeps nominal Matroska PCM bitrate and exact packet timing at ${fixture.name}`, async () => {
    const result = await probe(bytes);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output)).toEqual(fixture.expected);
  });
}

const shifted = gunzipSync(Buffer.from(fixtures[1]!.gzip, "base64"));
it("keeps the synchronous Matroska probe on the same nominal PCM rate", () => {
  expect(JSON.parse(evalSyncFfprobe(shifted, [...args, "-"])!)).toEqual(fixtures[1]!.expected);
});

for (const [options, bitRate] of [
  [["-unit"], "128000 bit/s"], [["-prefix"], "128 K"], [["-unit", "-prefix"], "128 Kbit/s"]
] as const) {
  it(`formats the nominal PCM bitrate with ${options.join(" ")}`, async () => {
    const result = await probe(shifted, [...options]);
    expect(result.exitCode, result.diagnostic).toBe(0);
    expect(JSON.parse(result.output).streams).toMatchObject([{ bit_rate: bitRate }]);
  });
}

it("rejects a Matroska PCM probe beyond its memory limit", async () => {
  const result = await probe(shifted, [], { maxMemoryBytes: 1 });
  expect(result.exitCode).not.toBe(0);
  expect(result.diagnostic).toContain("maxMemoryBytes");
});

it("rejects a Matroska PCM probe beyond its finite CPU limit", async () => {
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now += 10);
  try {
    await expect(probe(shifted, [], { maxCpuMs: 1 })).rejects.toThrow("maxCpuMs");
  } finally { vi.restoreAllMocks(); }
});
