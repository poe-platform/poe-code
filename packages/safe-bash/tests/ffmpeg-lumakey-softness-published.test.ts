import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three YUVA444P frames at each size, with zero and 0.2 softness.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-lumakey-softness.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; expectedHex: string }[];

for (const fixture of cases) {
  test(`bundled ffmpeg matches ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    const expected = Buffer.from(fixture.expectedHex, "hex");
    await writeFuseFile(fs, "/in", input);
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const planeSize = input.length / (3 * 4);
    for (let frame = 0; frame < 3; frame++) {
      const offset = frame * planeSize * 4;
      assert.deepEqual(output.subarray(offset, offset + planeSize * 3), input.subarray(offset, offset + planeSize * 3));
    }
    if (fixture.args.includes("16x12")) {
      assert.equal(input[0], 16);
      assert.equal(input[planeSize * 3], 91);
      assert.equal(output[planeSize * 3], fixture.args.includes("lumakey=softness=0.2") ? 70 : 91);
    }
    assert.ok(peak >= 512 * 1024 * 1024, "reserves the bounded runtime heap, including frame storage");
    assert.ok(checks > 1, "checks the execution budget while processing");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
