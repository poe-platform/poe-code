import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-repeatlast.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: ten 8x6 main frames and five opaque 4x3
// overlays at 4 fps. Both false and 0 leave the final five main frames bare.
for (const fixture of reference.cases) {
  test(`bundled overlay honors repeatlast: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(reference.inputHex, "hex");
    const secondary = Buffer.from(reference.secondHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", secondary);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
