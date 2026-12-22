import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: six YUV444P frames with four buffered slots.
// Store each input once and compact the recorded output to its frame order.
const fixtures: {
  width: number; input: string;
  profiles: { seed: number; order: number[]; sha256: string }[];
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/random-seed.json.gz", import.meta.url))).toString());

for (const { width, input: encoded, profiles } of fixtures) {
  for (const { seed, order, sha256 } of profiles) {
    it(`preserves all YUV planes through random's four-frame drain: ${width}x${width}, seed=${seed}`, async () => {
      const input = Buffer.from(encoded, "base64"), size = width * width * 3;
      const expected = Buffer.concat(order.map(n => input.subarray(n * size, (n + 1) * size)));
      assert.equal(createHash("sha256").update(expected).digest("hex"), sha256);
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${width}x${width}`, "-framerate", "4", "-i", "/in", "-vf", `random=frames=4:seed=${seed}`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/out"), expected);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
