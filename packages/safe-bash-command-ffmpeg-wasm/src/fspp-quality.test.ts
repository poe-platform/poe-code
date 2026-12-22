import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg n8.1.4-42-g989534991c: each setting was stable across 13 recordings.
// Keep this 192x64 planar reference independent of the older gray fixtures.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/fspp-quality.json.gz", import.meta.url))).toString()) as {
  cases: { name: string; args: string[]; inputHex: string; expectedHex: string }[];
};

test("fspp distinguishes quality 4 and 5 at fixed qp=8 on two 192x64 YUV420P frames", async t => {
  const outputs: Buffer[] = [];
  for (const sample of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(sample.inputHex, "hex");
    const expected = Buffer.from(sample.expectedHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args, fs, cwd: "/", env: {},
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * 192 * 64 * 3 / 2);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, `${sample.name}: first differing reference byte`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounded runtime and transfer buffers");
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs.length, 2);
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 24512);
});
