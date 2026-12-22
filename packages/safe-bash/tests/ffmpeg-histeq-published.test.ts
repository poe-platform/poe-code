import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-histeq.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 results: gray motion/texture and RGBA histogram intensity,
// including RGB clipping and the reference luminance stored in the fourth byte.
for (const fixture of fixtures) {
  test(`bundled histeq preserves native pixels and all frames: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, checks = 0;
    try {
      await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.outputDeflate, "base64")));
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled histeq retains five textured timestamps at four frames per second", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures[3]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] += ",showinfo";
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const timestamps = stderr.split("\n").filter(line => line.includes(" pts_time:")).map(line =>
    line.split(" pts_time:")[1]!.trimStart().split(" ")[0]);
  assert.deepEqual(timestamps, ["0", "0.25", "0.5", "0.75", "1"]);
});
