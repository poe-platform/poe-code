import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";

const selection = ["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json"];

async function probe(bytes: Uint8Array, args: string[] = [], options: MediaCommandsOptions = {}, cancelAt?: number) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.amr", bytes);
  const controller = new AbortController();
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  const spans: [number, number][] = [];
  let stdout = "", stderr = "", closes = 0;
  let metrics: Parameters<NonNullable<MediaCommandsOptions["onMetrics"]>>[0] | undefined;
  fs.read = async (...params) => {
    const chunk = await read(...params);
    spans.push([Number(params[2]), chunk.length]);
    if (cancelAt !== undefined && Number(params[2]) >= cancelAt) controller.abort(new Error("cancelled AMR read"));
    return chunk;
  };
  fs.release = async (...params) => { closes++; await release(...params); };
  const commandArgs = [...selection, ...args, "/in.amr"];
  try {
    let error: unknown;
    const result = await Promise.resolve(createFfprobeCommand({ ...options, onMetrics(stats) { metrics = stats; } }).execute({
      command: "ffprobe", ...createCommandArguments(commandArgs), cwd: "/", env: {}, fs,
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    })).catch(reason => { error = reason; });
    return { result, stdout, stderr, error, spans, closes, metrics, commandArgs };
  } finally { await fs.destroy(); }
}

for (const band of ["nb", "wb"]) {
  const header = band === "nb" ? 6 : 9, size = band === "nb" ? 32 : 61;
  const fixture = readFileSync(new URL(`./fixtures/mp4-ast/amr-copy-${band}.amr`, import.meta.url));
  function recording(frames: number) {
    // Repeat the complete reference frames, matching the recorded 128-frame inputs.
    const available = (fixture.length - header) / size;
    return Buffer.concat([fixture.subarray(0, header), ...Array.from({ length: frames }, (_, i) =>
      fixture.subarray(header + i % available * size, header + (i % available + 1) * size))]);
  }

  for (const maxMemoryBytes of [4096, 8192]) for (const explicit of [false, true]) {
    it(`bounds AMR-${band} metadata memory at ${maxMemoryBytes} bytes, explicit=${explicit}`, async () => {
      const peaks: number[] = [];
      for (const frames of [16, 32, 64, 128]) {
        const bytes = recording(frames);
        const result = await probe(bytes, explicit ? ["-f", "amr"] : [], {
          limits: { maxInputBytes: bytes.length, maxOutputBytes: 16384, maxMemoryBytes, maxCpuMs: 1000 }
        });
        expect(result.result?.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ programs: [], stream_groups: [], streams: [{
          codec_name: `amr_${band}`, sample_rate: band === "nb" ? "8000" : "16000", channels: 1
        }] });
        expect(result.metrics?.decodedFrames).toBe(0);
        expect(result.metrics!.peakMemoryBytes).toBeGreaterThan(0);
        peaks.push(result.metrics!.peakMemoryBytes);
        expect(Math.max(...result.spans.map(([, length]) => length))).toBeLessThanOrEqual(12);
      }
      expect(Math.max(...peaks)).toBe(Math.min(...peaks));
    });
  }

  it(`preserves AMR-${band} packet counts and full packet queries`, async () => {
    const bytes = recording(3);
    for (const args of [
      ["-count_packets", "-count_frames", "-show_entries", "stream=nb_read_packets,nb_read_frames"],
      ["-show_packets", "-show_data", "-show_data_hash", "sha256"],
      ["-show_streams", "-show_format"],
      ["-select_streams", "a:0"]
    ]) {
      const result = await probe(bytes, args);
      expect(result.result?.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(JSON.parse(evalSyncFfprobe(undefined, result.commandArgs, () => bytes)!));
      if (args[0] === "-count_packets") expect(JSON.parse(result.stdout).streams[0]).toMatchObject({ nb_read_packets: "3", nb_read_frames: "3" });
    }
  });

  it(`rejects malformed and truncated AMR-${band} frames`, async () => {
    const bytes = recording(3);
    const invalid = Buffer.from(bytes), reserved = Buffer.from(bytes);
    invalid[header + size] = 0x80; reserved[header + size] = 10 << 3;
    for (const input of [bytes.subarray(0, bytes.length - 1), invalid, reserved]) {
      const result = await probe(input);
      expect(result.result?.exitCode).toBe(1);
      expect(result.stderr).toContain("AMR frame");
      expect(result.stdout).toBe("");
      expect(result.closes).toBeGreaterThan(0);
    }
  });

  it(`keeps AMR-${band} resource limits and cancellation`, async () => {
    const bytes = recording(3);
    for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxMemoryBytes: 1 }, { maxStreams: 0 },
      { maxSamplesPerTrack: 2 }, { maxDurationSeconds: 0.03 }, { maxOutputBytes: 1 }]) {
      const result = await probe(bytes, ["-f", "amr"], { limits });
      expect(result.result?.exitCode, result.stderr).toBe(1);
      expect(result.stderr).toContain(Object.keys(limits)[0]);
      expect(result.stdout).toBe("");
      expect(result.closes).toBeGreaterThan(0);
    }
    const cancelled = await probe(bytes, ["-f", "amr"], {}, header + size);
    expect(cancelled.error).toEqual(new Error("cancelled AMR read"));
    expect(cancelled.stdout).toBe("");
    expect(cancelled.closes).toBeGreaterThan(0);
  });
}
