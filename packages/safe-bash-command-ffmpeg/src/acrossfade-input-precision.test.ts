import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 audioconvert.c converts DBL to FLT before af_afade.c
// multiplies by the fade gain. The fourth sample is an unfaded tail.
const zero = "0000000000000000";
for (const [firstFormat, secondFormat, faded, tail] of [
  ["f32le", "f64le", "000000000080873f", "0000000000a0a13f"],
  ["f32le", "f32le", "000000000080873f", "0000000000a0a13f"],
  ["f64le", "f64le", "555555150080873f", "0000001000a0a13f"]
] as const) {
  for (const overlap of [0, 1]) {
    for (const pipe of [false, true]) {
      it(`acrossfade converts ${secondFormat} to ${firstFormat} before fading, overlap=${overlap}, stdin=${pipe}`, async () => {
        const volume = Volume.fromJSON({});
        volume.writeFileSync("/first.raw", Buffer.alloc(firstFormat === "f32le" ? 12 : 24));
        const second = Buffer.alloc(secondFormat === "f32le" ? 16 : 32);
        for (const index of [1, 3]) {
          const value = 141 / 4096 + 2 ** -29;
          if (secondFormat === "f32le") second.writeFloatLE(value, index * 4);
          else second.writeDoubleLE(value, index * 8);
        }
        volume.writeFileSync("/second.raw", second);
        const stdout: Buffer[] = [];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: ["-v", "error", "-f", firstFormat, "-ar", "8000", "-ac", "1", "-i", "/first.raw",
            "-f", secondFormat, "-ar", "8000", "-ac", "1", "-i", pipe ? "pipe:0" : "/second.raw",
            "-filter_complex", `[0:a][1:a]acrossfade=ns=3:o=${overlap}[out]`,
            "-map", "[out]", "-f", "f64le", "pipe:1"],
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {
            if (pipe) for (let offset = 0; offset < second.length; offset += 23) yield second.subarray(offset, offset + 23);
          })(),
          stdout: { async write(bytes: Uint8Array) { stdout.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(Buffer.concat(stdout).toString("hex"), zero.repeat(overlap ? 1 : 4) + faded + zero + tail);
      });
    }
  }
}
