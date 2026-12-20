import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import cases from "./fixtures/flac-streaminfo/expected.json" with { type: "json" };

// FFmpeg/FFprobe 7.0.2 Wasm: mono PCM16 at 8 kHz, encoded in 576-sample frames.
async function probe(bytes: Uint8Array, audioStart: number, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.flac", bytes);
  const read = fs.read.bind(fs);
  let payloadBytes = 0, largestRead = 0, peakMemoryBytes = 0, output = "", diagnostic = "";
  fs.read = async (...args) => {
    const chunk = await read(...args);
    const offset = Number(args[2]);
    payloadBytes += Math.max(0, Math.min(offset + chunk.length, bytes.length) - Math.max(offset, audioStart));
    largestRead = Math.max(largestRead, chunk.length);
    return chunk;
  };
  try {
    const result = await createFfprobeCommand({ onMetrics(stats) { peakMemoryBytes = stats.peakMemoryBytes; } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(largestRead).toBeLessThanOrEqual(16384);
    return { output: JSON.parse(output), payloadBytes, peakMemoryBytes };
  } finally { await fs.destroy(); }
}

for (const fixture of cases) it(`skips valid FLAC frames for ${fixture.name}`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/flac-streaminfo/${fixture.samples}.flac`, import.meta.url));
  const result = await probe(bytes, fixture.audioStart, fixture.args);
  expect(result.output).toEqual(fixture.expected);
  expect(result.payloadBytes).toBe(0);
  expect(result.peakMemoryBytes).toBeLessThan(16384);
});

for (const flag of ["-count_frames", "-count_packets", "-show_frames", "-show_packets"]) {
  it(`scans valid FLAC frames for ${flag}`, async () => {
    const bytes = readFileSync(new URL("./fixtures/flac-streaminfo/36864.flac", import.meta.url));
    const result = await probe(bytes, 8286, ["-v", "error", flag, "-show_entries",
      flag === "-show_frames" ? "frame=nb_samples" : flag === "-show_packets" ? "packet=duration" : "stream=nb_read_frames,nb_read_packets", "-of", "json", "/in.flac"]);
    expect(result.payloadBytes).toBeGreaterThanOrEqual(bytes.length - 8286);
    if (flag === "-count_frames") expect(result.output.streams[0].nb_read_frames).toBe("64");
    if (flag === "-count_packets") expect(result.output.streams[0].nb_read_packets).toBe("64");
    if (flag === "-show_frames") expect(result.output.frames).toHaveLength(64);
    if (flag === "-show_packets") expect(result.output.packets).toHaveLength(64);
  });
}

it("scans FLAC frames when STREAMINFO does not declare the sample count", async () => {
  const bytes = readFileSync(new URL("./fixtures/flac-streaminfo/36864.flac", import.meta.url));
  bytes[21] = bytes[21]! & 240;
  bytes.fill(0, 22, 26);
  const result = await probe(bytes, 8286, ["-v", "error", "-show_entries", "stream=sample_rate,duration_ts", "-of", "json", "/in.flac"]);
  expect(result.output.streams).toEqual([{ sample_rate: "8000" }]);
  expect(result.payloadBytes).toBeGreaterThanOrEqual(bytes.length - 8286);
});

it("retains requested FLAC tags and container timing without reading frames", async () => {
  const bytes = readFileSync(new URL("./fixtures/flac-streaminfo/36864.flac", import.meta.url));
  const result = await probe(bytes, 8286, ["-v", "error", "-show_entries", "format=duration,size:format_tags=encoder", "-of", "json", "/in.flac"]);
  expect(result.output).toEqual({ format: { duration: "4.608000", size: "70887", tags: { encoder: "Lavf61.1.100" } } });
  expect(result.payloadBytes).toBe(0);
});
