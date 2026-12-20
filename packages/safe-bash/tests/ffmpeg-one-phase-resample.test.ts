import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const linearInterp of [0, 1]) {
  test(`bundled ffmpeg keeps one-tap one-phase samples with linear_interp=${linearInterp}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(9 * 16);
    for (let i = 0; i < 9; i++) {
      input.writeDoubleLE((i % 7 - 3) / 16, i * 16);
      input.writeDoubleLE((i % 5 - 2) / 32, i * 16 + 8);
    }
    // FFmpeg 7.0.2 and 5.1.4: all 13 stereo frames select floor(i * 8000 / 11025).
    const expected = Buffer.concat([0, 0, 1, 2, 2, 3, 4, 5, 5, 6, 7, 7, 8]
      .map(i => input.subarray(i * 16, (i + 1) * 16)));
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
          "-af", `aresample=11025:filter_size=0:phase_shift=0:linear_interp=${linearInterp}:exact_rational=0`,
          "-f", "f64le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally { await fs.destroy(); }
  });
}

// Recorded FFmpeg 7.0.2 PCM16 impulse responses; ordinary multiphase
// interpolation must still change the samples when enabled.
for (const [linearInterp, hash] of [
  [0, "6922fd4ce4bf1c654e91b38430a3a79fce5b36f8c2dc18868d4f3f73dfe3a8bf"],
  [1, "52a53cdb05725d4be4e7db0793a349b09e349cbb06b232370dd72c8fbcbb1125"]
] as const) {
  test(`bundled ffmpeg retains multiphase linear_interp=${linearInterp}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(96 * 2);
    input.writeInt16LE(25000, 30 * 2);
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `aresample=11025:phase_shift=2:linear_interp=${linearInterp}`, "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 133 * 2);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    } finally { await fs.destroy(); }
  });
}
