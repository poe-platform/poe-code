import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 af_afade.c uses separate FADE calls without overlap:
// a negative floating-point input multiplied by a zero gain remains -0.
// CROSSFADE adds both inputs; integer PCM has no signed zero.
for (const [format, positive, negative, zero, negativeZero, output] of [
  ["f64le", "000000000000e03f", "000000000000e0bf", "0000000000000000", "0000000000000080", "f64le"],
  ["f32le", "0000003f", "000000bf", "00000000", "00000080", "f32le"],
  ["s16le", "0040", "00c0", "0000", "0000", "s16le"],
  ["s32le", "00000040", "000000c0", "00000000", "00000000", "s32le"],
  ["s16le", "0040", "00c0", "0000000000000000", "0000000000000000", "f64le"],
  ["s32le", "00000040", "000000c0", "0000000000000000", "0000000000000000", "f64le"]
] as const) {
  for (const overlap of [0, 1]) {
    for (const reverse of [false, true]) {
      it(`acrossfade preserves zero signs for ${format} to ${output}, overlap=${overlap}, reverse=${reverse}`, async () => {
        const volume = Volume.fromJSON({
          "/first.raw": Buffer.from(reverse ? negative : positive, "hex"),
          "/second.raw": Buffer.from(reverse ? positive : negative, "hex")
        });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", format, "-ar", "8000", "-ac", "1", "-i", "/first.raw",
            "-f", format, "-ar", "8000", "-ac", "1", "-i", reverse ? "pipe:0" : "/second.raw",
            "-filter_complex", `[0:a][1:a]acrossfade=ns=1:o=${overlap}[out]`,
            "-map", "[out]", "-f", output, "/out.raw"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {
            if (reverse) {
              const bytes = volume.readFileSync("/second.raw") as Buffer;
              for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
            }
          })(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal((volume.readFileSync("/out.raw") as Buffer).toString("hex"),
          overlap ? zero : reverse ? negativeZero + zero : zero + negativeZero);
      });
    }
  }
}
