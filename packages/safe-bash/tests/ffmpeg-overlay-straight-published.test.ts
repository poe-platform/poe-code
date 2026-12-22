import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-straight.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four YUV444P main frames and three YUVA444P
// foreground frames at 4 fps, with alpha 0, 32, 64, 96, 128, 192, 224, 255.
for (const fixture of reference.cases) {
  test(`bundled YUV444 straight overlay preserves fractional coverage through ${fixture.name} EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(reference.main, "hex");
    const overlay = Buffer.from(reference.overlay, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", overlay);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.output, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), overlay);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}
