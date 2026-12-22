import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Six 32x24 gray frames and compact metadata recorded with FFmpeg 7.0.2.
// The first pair has a wider rectangle than either subsequent pair.
const input = inflateSync(Buffer.from(
  "eJzt1UEKgDAMRNEcw+P3OD2WCCKCSQcpQlL/bB9dtDNQs27jjL2LqPOHb0Eub27wKi76VfvI7OwfZ/9z+8/gfjc3d7st5OJ+6n3wQNl/DWf/n3iO/ce/6+ntEfyNi/dV/azr7P8Xvuz+d66F7r4=",
  "base64"
));
const wide = [4, 27, 4, 19, 24, 16, 4, 4];
const narrow = [9, 22, 8, 15, 12, 8, 10, 8];
const medium = [6, 25, 6, 17, 20, 12, 6, 6];
const names = ["x1", "x2", "y1", "y2", "w", "h", "x", "y"];

for (const skip of [0, 2]) {
  test(`bundled cropdetect excludes ${skip} skipped frames from metadata and running bounds`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x24", "-framerate", "4", "-i", "/in", "-vf",
        `cropdetect=limit=16:round=2:skip=${skip}:reset=0:max_outliers=1:mode=black,metadata=mode=print`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 6 * 32 * 24);
    assert.deepEqual(output, input);
    const rectangles = skip === 0 ? [wide, wide, wide, wide, wide, wide] : [narrow, narrow, medium, medium];
    const metadata = stderr.split("\n").filter(line => line.includes("Parsed_metadata"))
      .map(line => line.slice(line.indexOf("] ") + 2));
    assert.deepEqual(metadata, rectangles.flatMap((rectangle, index) => [
      `frame:${index + skip}    pts:${index + skip}       pts_time:${(index + skip) / 4}`,
      ...names.map((name, i) => `lavfi.cropdetect.${name}=${rectangle[i]}`),
      "lavfi.cropdetect.limit=16.000000"
    ]));
    assert.deepEqual(stderr.split("\n").filter(line => line.includes("crop="))
      .map(line => line.slice(line.indexOf("crop="))),
    rectangles.map(rectangle => `crop=${rectangle.slice(4).join(":")}`));
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
