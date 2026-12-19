import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/premultiply/yuva444p.raw", import.meta.url));
const premultiplied = readFileSync(new URL("./fixtures/premultiply/premultiplied.raw", import.meta.url));
const planeSize = 32 * 24;

// Recorded @ffmpeg/core 0.12.10 outputs: six 32x24 YUVA444P frames.
for (const [filter, retainedPlane] of [
  ["premultiply=inplace=1", 3],
  ["premultiply=inplace=1:planes=1", 1],
  ["premultiply=inplace=1:planes=0", 0],
  ["premultiply=inplace=1:enable=0", 0]
] as const) {
  it(`bundled ffmpeg retains YUVA444P planes across six frames for ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", "32x24", "-framerate", "25", "-i", "/in", "-vf", filter,
          "-vsync", "0", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 6 * planeSize * 4);
      for (let frame = 0; frame < 6; frame++) {
        const start = frame * planeSize * 4;
        const retained = start + planeSize * retainedPlane;
        // Upstream builds differ by one in premultiplication rounding.
        for (let index = start; index < retained; index++) {
          assert.ok(Math.abs(output[index]! - premultiplied[index]!) <= 1,
            `sample ${index}: expected ${premultiplied[index]}, received ${output[index]}`);
        }
        assert.deepEqual(output.subarray(retained, start + planeSize * 4), input.subarray(retained, start + planeSize * 4));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
