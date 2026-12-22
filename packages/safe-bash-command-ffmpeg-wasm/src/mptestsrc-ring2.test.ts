import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 YUV420P frame hashes: r=4:d=0.5:test=ring2.
const hashes = [
  "e0647553dcf86a8ce6760f87b6a18e097cca0a2dd84ccdfaaa3eb2e070f6c2a3",
  "5c1ad473c552b8e6150001df50c3c9c5f9a7a910e5963765b55cf8c58e8e106d"
];

for (const [selection, frames] of [["test=ring2", 2], ["test=ring2", 1], ["t=ring2", 1]] as const) {
  test(`mptestsrc ${selection} matches ${frames} native radial ramp frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", `mptestsrc=r=4:d=0.5:${selection}`,
        "-frames:v", String(frames), "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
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
    assert.equal(output.length, frames * 393216);
    for (let i = 0; i < frames; i++) {
      const frame = output.subarray(i * 393216, (i + 1) * 393216);
      assert.equal(createHash("sha256").update(frame).digest("hex"), hashes[i]);
      assert.ok(frame.subarray(131072, 262144).every(value => value === 0), "black lower half");
      assert.ok(frame.subarray(262144).every(value => value === 128), "neutral chroma");
      assert.deepEqual([frame[128 * 512 + 128], frame[128 * 512 + 384]], i ? [255, 0] : [128, 128]);
      assert.deepEqual([frame[128 * 512 + 129], frame[128 * 512 + 385]], [129, 129]);
    }
    assert.ok(checks > 1, "generation consults the caller budget");
    assert.ok(peak >= output.length);
    assert.equal(reserved, 0);
  });
}
