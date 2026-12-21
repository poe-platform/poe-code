import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 routing and zero-adaptation controls: stereo f64le at 8 kHz.
for (const [length, mode] of [[65, "i"], [257, "d"], [1025, "o"], [257, "e"], [257, "n"]] as const) {
  test(`bundled arls matches the ${length}-sample ${mode} model`, async () => {
    const adaptive = mode === "e" || mode === "n";
    // Spaced impulses keep the regressor covariance diagonal. With delta=2,
    // each tap's residual is desired/(1 + 2*count*amplitude²), independently
    // of the other taps. Distinct stereo amplitudes exercise separate state.
    const input = Array.from({ length }, (_, i) => adaptive
      ? i % 16 === 0 ? [0.5, -0.25] : [0, 0]
      : [(i % 7 - 3) / 16, (i % 11 - 5) / 32]);
    const desired = input.map(([l, r], i) => mode === "o" ? [0, 0] : adaptive
      ? [([0.5, 0.25, 0, -0.125][i % 16] ?? 0) * 0.5,
        ([0.25, -0.5, 0, 0.125][i % 16] ?? 0) * -0.25]
      : [l! / 2 + (i % 3 - 1) / 64, r! / 2 + (i % 5 - 2) / 128]);
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    try {
      for (const [name, frames] of [["/input", input], ["/desired", desired]] as const) {
        const bytes = Buffer.alloc(length * 16);
        frames.forEach((frame, i) => frame.forEach((value, c) => bytes.writeDoubleLE(value, i * 16 + c * 8)));
        await writeFuseFile(fs, name, bytes);
      }
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/input",
          "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/desired", "-filter_complex",
          `[0:a]asetnsamples=n=32:p=0[a];[1:a]asetnsamples=n=32:p=0[b];[a][b]arls=order=${adaptive ? 16 : 4}:out_mode=${mode}:precision=double[out]`,
          "-map", "[out]", "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const expected = Buffer.alloc(length * 4);
      (mode === "i" ? input : desired).forEach((frame, i) => frame.forEach((value, c) =>
        expected.writeInt16LE(value * 32768, i * 4 + c * 2)));
      const actual = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(actual.length, expected.length);
      if (adaptive) {
        for (let i = 0; i < length; i++) for (let channel = 0; channel < 2; channel++) {
          const count = Math.floor(i / 16);
          const residual = desired[i]![channel]! / (1 + count * (channel === 0 ? 0.5 : 0.125));
          const estimate = desired[i]![channel]! - residual;
          const value = mode === "e" ? estimate : input[i]![channel]! - estimate;
          assert.ok(Math.abs(actual.readInt16LE(i * 4 + channel * 2) - value * 32768) <= 0.5,
            `sample ${i}, channel ${channel}`);
        }
      } else assert.deepEqual(actual, expected);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled arls enforces input limits and releases its reservation", async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/input", new Uint8Array(16));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits: { maxInputBytes: 1 } }).execute({
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/input",
        "-filter_complex", "[0:a]asplit[a][b];[a][b]arls=order=4[out]", "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("limit exceeded"), stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
