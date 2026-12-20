import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2 and FFmpeg 5.1.4 WASM: PCM16 [0, 4096, -4096, 0].
for (const format of ["fltp", "dblp", "s16p", "s32p"]) {
  for (const [gain, floating, integer] of [
    ["-1", "0000000000000080000000000000c0bf000000000000c03f0000000000000080",
      "0000000000000000000000000000c0bf000000000000c03f0000000000000000"],
    ["0.5", "0000000000000000000000000000b03f000000000000b0bf0000000000000000",
      "0000000000000000000000000000b03f000000000000b0bf0000000000000000"],
    ["1", "0000000000000000000000000000c03f000000000000c0bf0000000000000000",
      "0000000000000000000000000000c03f000000000000c0bf0000000000000000"]
  ]) {
    it(`preserves pan product bits for ${format} gain ${gain}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from("0000001000f00000", "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "12000", "-ac", "1", "-i", "/in",
          "-af", `aformat=sample_fmts=${format},pan=mono|c0=${gain}*c0`, "-f", "f64le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), format.startsWith("s") ? integer : floating);
    });
  }
}

for (const format of ["fltp", "dblp"]) {
  for (const [expression, expected] of [
    ["-1*c1+0*c0", "00000000000000800000000000000000"],
    ["c1", "00000000000000000000000000000080"],
    ["-1*c1-1*c2", "00000000000000000000000000000000"]
  ]) {
    it(`retains zero-gain isolation and mixing signs in ${format}: ${expression}`, async () => {
      // Frames [NaN, +0, +0] and [NaN, -0, -0].
      const volume = Volume.fromJSON({ "/in": Buffer.from("0000c07f00000000000000000000c07f0000008000000080", "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "f32le", "-ar", "12000", "-ac", "3", "-i", "/in",
          "-filter_complex", `[0:a]aformat=sample_fmts=${format},pan=mono|c0=${expression}[out]`,
          "-map", "[out]", "-f", "f64le", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected);
    });
  }
}
