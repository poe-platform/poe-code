import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2 gives (x, y, 0) throughout these recorded crop regions.
for (const [x, y] of [[0, 0], [17, 19], [123, 71]] as const) {
  test(`bundled allrgb generates the 8x8 region at ${x},${y}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "allrgb=rate=1:duration=1",
        "-vf", `crop=8:8:${x}:${y}`, "-frames:v", "1", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(Array.from({ length: 8 * 8 * 3 }, (_, i) =>
      i % 3 === 0 ? x + Math.floor(i / 3) % 8 : i % 3 === 1 ? y + Math.floor(i / 24) : 0));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
