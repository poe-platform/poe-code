import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-avsynctest-cycle.json" with { type: "json" };

// FFmpeg 7.0.2 references: every YUV420P frame before and after the pulse boundary.
for (const fixture of cases) {
  test(`bundled avsynctest preserves ${fixture.name} raster and duration`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const bytes = await readFuseFile(fs, "/out");
      assert.equal(bytes.length, fixture.frameBytes * fixture.hashes.length);
      assert.deepEqual(fixture.hashes.map((_, i) => createHash("sha256")
        .update(bytes.subarray(i * fixture.frameBytes, (i + 1) * fixture.frameBytes)).digest("hex")), fixture.hashes);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("cycling keeps both output labels and the synchronized audio pulse", async () => {
  const outputs: Uint8Array[] = [];
  for (const cycle of [0, 1]) {
    const fs = createMemoryFuseFileSystem();
    try {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
          `avsynctest=s=320x180:fr=10:sr=8000:a=0.5:p=1:dl=0:d=1.2:c=${cycle}[out1][out0]`,
          "-map", "0:1", "-f", "s32le", "/audio", "-map", "0:0", "-f", "rawvideo", "/video"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const audio = await readFuseFile(fs, "/audio");
      const video = await readFuseFile(fs, "/video");
      assert.equal(audio.length, 9600 * 4);
      assert.equal(video.length, 12 * 320 * 180 * 1.5);
      assert.ok(audio.subarray(0, 800 * 4).some(byte => byte !== 0));
      assert.ok(audio.subarray(800 * 4, 8000 * 4).every(byte => byte === 0));
      assert.deepEqual(audio.subarray(0, 800 * 4), audio.subarray(8000 * 4, 8800 * 4));
      outputs.push(audio);
    } finally { await fs.destroy(); }
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
