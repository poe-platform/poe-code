import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUVA444P main frames at 4 fps and three reference
// frames at 3 fps, at 8x8 and 16x16. Both LUT depths return eight-bit YUVA444P.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-lut2-depth.json.gz", import.meta.url
))).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; expectedHex: string;
}[];

for (const fixture of cases) {
  test(`bundled lut2 applies output depth before YUVA444P conversion: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const main = Buffer.from(fixture.inputHex, "hex");
    const reference = Buffer.from(fixture.secondHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", reference);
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
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing recorded byte");
    if (fixture.args[fixture.args.indexOf("-video_size") + 1] === "8x8") {
      const graph = fixture.args[fixture.args.indexOf("-filter_complex") + 1]!;
      assert.deepEqual([output[0], output[64], output[128], output[192]],
        graph.endsWith("d=10") ? [4, 54, 50, 45] : [16, 217, 199, 181]);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded worker heap including retained frames");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}
