import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves gray frames and reports bench timings", async () => {
  const input = Buffer.alloc(32 * 32 * 4);
  for (let n = 0; n < 4; n++) {
    for (let y = 4; y < 28; y++) input.fill(200, n * 1024 + y * 32 + 4 + n, n * 1024 + y * 32 + 28);
  }
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "verbose", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "bench=start,bench=stop",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    const reports = stderr.split("\n").filter(line => line.includes("] t:"));
    assert.ok(reports.length > 0, stderr);
    for (const line of reports) {
      const fields = line.slice(line.indexOf("]") + 1).trim().split(" ");
      assert.deepEqual(fields.map(field => field.split(":")[0]), ["t", "avg", "max", "min"]);
      assert.ok(fields.every(field => {
        const value = Number(field.split(":")[1]);
        return Number.isFinite(value) && value >= 0;
      }), line);
    }
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
