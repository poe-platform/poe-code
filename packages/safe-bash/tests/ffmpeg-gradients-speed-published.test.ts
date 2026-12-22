import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// SHA-256 of recorded FFmpeg 7.0.2 RGBA output: four frames at each speed.
// The endpoints rotate around the frame center by speed radians per frame.
for (const [width, height, staticHash, rotatingHash] of [
  [8, 6, "4e6b0e5eb0399e81b1e518a577bb36687b942278a3d9e06fb6a17dfc1abbd9f6", "e36cefcc07e3777cd34198e9f69ee691a23ccd345936a691a3c4a1e24d8dcfc6"],
  [16, 12, "c85f4ad86a3839d73038e4c1155634d3e0c57b88d48e9b62804da49f71c0c466", "112e7c2ae35624d04c21789857bb0993f35a1e83792aaeb0c838f2822bc5720b"],
  [24, 18, "57b35a464b41d0a6744e81faf4376f505e5eafbefa3b588340d2c319b3984477", "b017d137990661db1bffd9b1f27b110a17cfa158cc277a197771985f0a1be384"]
] as const) {
  test(`bundled gradients rotates endpoints between frames at ${width}x${height}`, async t => {
    const frameBytes = width * height * 4;
    let baseline: Buffer | undefined;
    for (const [speed, expectedHash] of [[0, staticHash], [0.25, rotatingHash]] as const) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
          `gradients=size=${width}x${height}:rate=4:duration=1:seed=42:x0=0:y0=0:x1=${width - 1}:y1=${height - 1}:nb_colors=8:type=linear:c0=red:c1=yellow:c2=blue:c3=green:c4=white:c5=cyan:c6=purple:c7=black:speed=${speed}`,
          "-frames:v", "8", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frameBytes * 4);
      assert.equal(createHash("sha256").update(output).digest("hex"), expectedHash);
      if (speed === 0) {
        baseline = output;
        for (let frame = 1; frame < 4; frame++) {
          assert.deepEqual(output.subarray(frame * frameBytes, (frame + 1) * frameBytes), output.subarray(0, frameBytes));
        }
      } else {
        assert.deepEqual(output.subarray(0, frameBytes), baseline!.subarray(0, frameBytes));
        for (let frame = 1; frame < 4; frame++) {
          const start = frame * frameBytes, end = start + frameBytes;
          assert.notDeepEqual(output.subarray(start, end), baseline!.subarray(start, end));
          assert.notDeepEqual(output.subarray(start, end), output.subarray(start - frameBytes, start));
        }
      }
      assert.ok(checks > 1, "generation must keep consulting the caller budget");
      assert.ok(peak >= output.length, "frame memory must be admitted");
      assert.equal(reserved, 0);
    }
  });
}
