import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/lut2-pass.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: three main frames, one secondary frame, including alpha.
for (const fixture of fixtures) {
  test(`lut2 passes remaining main frames through: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = fixture.inputs.map(input => inflateSync(Buffer.from(input, "base64")));
    for (const [index, input] of inputs.entries()) await writeFuseFile(fs, `/${index}`, input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.expected, "base64")));
    const frameBytes = inputs[1]!.length;
    assert.equal(output.length, 3 * frameBytes);
    assert.notDeepEqual(output.subarray(0, frameBytes), inputs[0]!.subarray(0, frameBytes));
    assert.deepEqual(output.subarray(frameBytes), inputs[0]!.subarray(frameBytes));
    for (const [index, input] of inputs.entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${index}`)), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
