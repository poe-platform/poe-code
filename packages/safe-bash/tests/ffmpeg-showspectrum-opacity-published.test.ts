import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-showspectrum-opacity.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: 1024 stereo samples at 8 kHz, 16 YUVA444P frames.
// Compare raw planes so an intermediate opaque RGB conversion cannot pass.
test("bundled showspectrum applies opacity to native alpha without changing YUV", async t => {
  const input = inflateSync(Buffer.from(reference.input, "base64"));
  const outputs: Buffer[] = [];
  for (const fixture of reference.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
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
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    assert.equal(output.length, 16 * 32 * 32 * 4);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded YUVA byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "charges the runtime heap, including planes and transform scratch");
    assert.ok(checks > 1, "checks the execution budget during processing");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  const [opaque, quarter] = outputs;
  const plane = 32 * 32;
  let decreased = 0;
  for (let frame = 0; frame < 16; frame++) {
    const offset = frame * plane * 4;
    assert.deepEqual(quarter!.subarray(offset, offset + 3 * plane), opaque!.subarray(offset, offset + 3 * plane));
    for (let index = offset + 3 * plane; index < offset + 4 * plane; index++) {
      assert.ok(quarter![index]! <= opaque![index]!);
      if (quarter![index]! < opaque![index]!) decreased++;
    }
  }
  assert.equal(decreased, 4352);
  assert.equal(Math.max(...opaque!.subarray(3 * plane, 4 * plane)), 202);
  assert.equal(Math.max(...quarter!.subarray(3 * plane, 4 * plane)), 50);
});
