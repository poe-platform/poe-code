import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

for (const format of ["yuv444p", "yuv420p", "rgba"]) {
  for (const [first, last, replace] of [[0, 0, 0], [1, 2, 1], [3, 7, 0]] as const) {
    it(`freezeframes=${first}:${last}:${replace} retains exact ${format} donor samples and source timestamps`, async () => {
      const inputs = [0, 1].map(side => Array.from({ length: 4 }, (_, frame) => {
        if (format === "rgba") {
          return Buffer.from(Array.from({ length: 48 }, (_, pixel) => {
            const x = pixel % 8, y = Math.floor(pixel / 8);
            return [(x * 17 + side * 101 + frame * 19) % 256,
              (y * 31 + frame * 23 + side * 39) % 256,
              (x * 13 + y * 11 + side * 71) % 256, (x * 29 + y * 17 + frame * 7) % 256];
          }).flat());
        }
        return Buffer.concat([0, 1, 2].map(plane => Buffer.from(
          Array.from({ length: format === "yuv444p" || plane === 0 ? 48 : 12 },
            (_, sample) => (side * 103 + frame * 29 + plane * 67 + sample * 17 + 3) % 256))));
      }));
      const volume = Volume.fromJSON({
        "/left": Buffer.concat(inputs[0]!), "/right": Buffer.concat(inputs[1]!)
      });
      let diagnostic = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", ...["/left", "/right"].flatMap(path => [
          "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6", "-framerate", "4", "-i", path
        ]), "-filter_complex", `[0:v][1:v]freezeframes=first=${first}:last=${last}:replace=${replace}[v]`,
        "-map", "[v]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "framehash", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, diagnostic);
      const output = volume.readFileSync("/out", "utf8") as string;
      assert.ok(output.includes("#tb 0: 1/4\n"), output);
      assert.ok(output.includes("#dimensions 0: 8x6\n"), output);
      // FFmpeg 7.0.2 keeps donor pixels and the original frame's PTS and duration.
      const expected = inputs[0]!.map((frame, index) =>
        index >= first && index <= last ? inputs[1]![replace]! : frame);
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())),
      expected.map((frame, index) => ["0", String(index), String(index), "1", String(frame.length),
        createHash("sha256").update(frame).digest("hex")]));
    });
  }
}
