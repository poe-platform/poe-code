import { expect, it } from "vitest";
import type { MediaResourceLimits } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function probe(format: string, bytes: Uint8Array, input: string, limits: MediaResourceLimits = {},
  signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const args = ["-v", "error", "-f", format, "-show_entries", "packet=pts,dts,duration,pos,size", "-of", "json", input];
  let stdout = "", stderr = "", peakMemoryBytes = 0;
  try {
    if (input !== "pipe:0") await writeFuseFile(fs, input, bytes);
    const result = await createFfprobeCommand({ limits, onMetrics(metrics) { peakMemoryBytes = metrics.peakMemoryBytes; } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
      stdin: { async *[Symbol.asyncIterator]() {
        if (input === "pipe:0") for (let start = 0; start < bytes.length; start += 509) yield bytes.subarray(start, start + 509);
      } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr, peakMemoryBytes, args };
  } finally { await fs.destroy(); }
}

for (const format of ["s16le", "u8", "alaw", "mulaw"]) for (const input of ["/in.raw", "pipe:0"]) {
  it(`reports both ${format} packet spans from ${input} within 24 KiB`, async () => {
    const width = format === "s16le" ? 2 : 1;
    const bytes = Uint8Array.from({ length: 4113 * width }, (_, index) => (index * 11 + 3) & 255);
    const control = await probe(format, bytes, input);
    const result = await probe(format, bytes, input, { maxMemoryBytes: 24576 });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(control.stdout);
    expect(JSON.parse(result.stdout)).toEqual({ packets: [
      { pts: 0, dts: 0, duration: 4096, pos: "0", size: String(4096 * width) },
      { pts: 4096, dts: 4096, duration: 17, pos: String(4096 * width), size: String(17 * width) }
    ] });
    expect(result.peakMemoryBytes).toBeLessThanOrEqual(24576);
    expect(evalSyncFfprobe(input === "pipe:0" ? bytes : undefined, result.args, () => bytes)).toBe(result.stdout);
  });
}

it("retains raw packet input, output, sample, memory, CPU and cancellation limits", async () => {
  const bytes = new Uint8Array(4113);
  for (const input of ["/in.raw", "pipe:0"]) {
    for (const [limit, value] of Object.entries({ maxInputBytes: 4112, maxOutputBytes: 32, maxSamplesPerTrack: 1, maxMemoryBytes: 1 })) {
      const result = await probe("u8", bytes, input, { [limit]: value });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(limit === "maxInputBytes" && input === "/in.raw" ? "EFBIG" : limit);
      expect(result.stdout).toBe("");
    }
    await expect(probe("u8", bytes, input, { maxCpuMs: -1 })).rejects.toThrow("maxCpuMs");
    await expect(probe("u8", bytes, input, {}, AbortSignal.abort())).rejects.toThrow(/abort/i);
  }
});
