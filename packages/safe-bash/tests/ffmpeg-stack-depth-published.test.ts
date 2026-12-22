import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three primary frames and two secondary frames at 4 fps.
// Both bytes of every Y/U/V sample matter, including subsampled chroma and EOF reuse.
const fixtures = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/ffmpeg-stack-depth.json.gz", import.meta.url)
)).toString()) as {
  name: string; args: string[]; inputHex: string; secondHex: string; outputHex: string;
}[];

for (const fixture of fixtures) for (const shortest of [false, true]) {
  test(`bundled ffmpeg preserves planar words in ${fixture.name}, shortest=${shortest}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    const second = Buffer.from(fixture.secondHex, "hex");
    const recording = Buffer.from(fixture.outputHex, "hex");
    // Stopping at the secondary EOF keeps exactly the first two recorded frames.
    const expected = shortest ? recording.subarray(0, recording.length * 2 / 3) : recording;
    const args = fixture.args.map((arg, index) =>
      shortest && fixture.args[index - 1] === "-filter_complex"
        ? arg.replace("[o]", ":shortest=1[o]") : arg);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", second);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    assert.ok(peak > input.length + second.length + expected.length);
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
  });
}
