import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "./fixtures/ffmpeg-v360-alpha-mask.json" with { type: "json" };

// FFmpeg 7.0.2: three 16x8 GBRAP frames at 3 fps, independently checked with
// pixel-center spherical rays and endpoint-scaled flat input coordinates.
for (const fixture of recording.cases) {
  test(`bundled v360 matches every recorded GBRAP byte for ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(recording.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const pixels = 16 * 8;
    assert.equal(output.length, pixels * 4 * 3);
    assert.deepEqual(output, expected);
    for (let frame = 0; frame < 3; frame++) {
      const offset = frame * pixels * 4;
      assert.deepEqual(output.subarray(offset, offset + pixels * 3), input.subarray(offset, offset + pixels * 3));
      assert.deepEqual(new Set(output.subarray(offset + pixels * 3, offset + pixels * 4)),
        new Set(fixture.name === "alpha_mask1" ? [0, 255] : [255]));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
