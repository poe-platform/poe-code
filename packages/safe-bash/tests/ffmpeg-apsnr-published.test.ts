import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PSNR for stereo double samples, framed in groups of 32.
for (const [frames, logs] of [
  [65, ["1414.07", "1413.55"]], [257, ["1414.05", "1413.61"]], [1025, ["1414.06", "1413.6"]]
] as const) {
  test(`bundled apsnr passes through ${frames} stereo frames and reports native PSNR`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(frames * 16);
    const reference = Buffer.alloc(frames * 16);
    const expected = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
      const samples = [(i % 7 - 3) / 16, (i % 11 - 5) / 32];
      for (let channel = 0; channel < 2; channel++) {
        const sample = samples[channel]!;
        input.writeDoubleLE(sample, (i * 2 + channel) * 8);
        reference.writeDoubleLE(sample / 2 + (channel === 0 ? (i % 3 - 1) / 64 : (i % 5 - 2) / 128),
          (i * 2 + channel) * 8);
        expected.writeInt16LE(sample * 32768, i * 4 + channel * 2);
      }
    }
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/ref", reference);
    let stderr = "";
    let reserved = 0;
    let reservations = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/ref", "-filter_complex",
        "[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];[a][b]apsnr[out]",
        "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reservations++; reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    for (const [channel, value] of logs.entries()) assert.ok(stderr.includes(`PSNR ch${channel}: ${value} dB`), stderr);
    assert.ok(reservations > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxFileBytes: 16 }, { maxOperations: 1 }]) {
  test(`bundled apsnr enforces ${Object.keys(limits)[0]} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(65 * 16);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-filter_complex", "[0:a]asplit[a][b];[a][b]apsnr[out]", "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    assert.equal(reserved, 0);
  });
}
