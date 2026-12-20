import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const format of ["gray16le", "gray16be", "rgb48le", "rgb48be"]) {
  const channels = format.startsWith("gray") ? 1 : 3;
  const stride = 2 * channels * 2;
  const frameBytes = stride * 4;
  const input = Buffer.alloc(frameBytes * 2);
  for (let frame = 0; frame < 2; frame++) for (let row = 0; row < 4; row++) {
    for (let x = 0; x < 2; x++) for (let channel = 0; channel < channels; channel++) {
      const value = 1001 + frame * 177 + row * 59 + x * 23 + channel * 13007;
      const offset = frame * frameBytes + row * stride + (x * channels + channel) * 2;
      if (format.endsWith("le")) input.writeUInt16LE(value, offset);
      else input.writeUInt16BE(value, offset);
    }
  }
  for (const order of ["bff", "tff", "prog"]) for (const target of ["bff", "tff"]) {
    it(`fieldorder retains ${format} sample words from ${order} to ${target}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", format, "-s", "2x4", "-r", "5", "-i", "/in",
          "-vf", `setfield=${order},fieldorder=${target}`, "-fps_mode", "passthrough",
          "-pix_fmt", format, "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, input.length);
      if (order === "prog" || order === target) {
        assert.deepEqual(output, input);
        return;
      }
      // Only interior rows have an unambiguous source independent of edge handling.
      const shift = target === "tff" ? 1 : -1;
      for (let frame = 0; frame < 2; frame++) for (const row of [1, 2]) {
        const start = frame * frameBytes + row * stride;
        const source = start + shift * stride;
        assert.deepEqual(output.subarray(start, start + stride), input.subarray(source, source + stride));
      }
    });
  }
}
