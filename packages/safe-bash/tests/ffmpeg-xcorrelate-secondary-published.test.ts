import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUV444P primary frames at 4 fps and three
// changing 4x4 templates at 3 fps. secondary=0 retains the first template;
// secondary=1 follows the current template, including its final frame at EOF.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-xcorrelate-secondary.json.gz", import.meta.url
))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const fixture of fixtures) {
  test(`bundled ${fixture.name} matches recorded template selection`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(fixture.inputHex, "hex");
    const secondary = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", secondary);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    const expected = Buffer.from(fixture.expectedHex, "hex");
    assert.equal(output.length, main.length, "preserves all six primary frames");
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing recorded byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
    assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded heap including retained templates");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}
