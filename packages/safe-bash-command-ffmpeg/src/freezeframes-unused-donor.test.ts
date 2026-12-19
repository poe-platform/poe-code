import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

for (const format of ["rgba", "yuv444p", "yuv420p"]) {
  for (const first of [3, 4, 10]) {
    it(`freezeframes first=${first} only requires a missing ${format} donor when used`, async () => {
      const frameSize = format === "rgba" ? 192 : format === "yuv444p" ? 144 : 72;
      const frames = Array.from({ length: 4 }, (_, frame) => Buffer.from(
        Array.from({ length: frameSize }, (_, sample) => (3 + frame * 29 + sample * 17) % 256)));
      const volume = Volume.fromJSON({
        "/left": Buffer.concat(frames),
        "/right": Buffer.concat(frames.map(frame => frame.map(value => (value + 103) % 256))),
        "/out": "existing output"
      });
      const before = volume.toJSON();
      let diagnostic = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
          "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
        ]), "-filter_complex", `[0:v][1:v]freezeframes=first=${first}:last=12:replace=9[v]`,
        "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
      } as never, volume);
      if (first < frames.length) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(diagnostic.includes("freezeframes: replacement frame is unavailable"), diagnostic);
        assert.deepEqual(volume.toJSON(), before);
        return;
      }
      assert.equal(result.exitCode, 0, diagnostic);
      const output = volume.readFileSync("/out", "utf8") as string;
      assert.ok(output.includes("#tb 0: 1/4\n"), output);
      assert.ok(output.includes("#dimensions 0: 8x6\n"), output);
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())),
      frames.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
        createHash("sha256").update(frame).digest("hex")]));
    });
  }
}
