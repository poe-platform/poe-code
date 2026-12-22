import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-widen-alpha.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs for two 4x4 frames. Packed alpha widens
// through 14-bit precision: 7 becomes 1796 and 30 becomes 7708, in either endian.
for (const recording of cases) {
  test(`bundled ffmpeg matches alpha widening for ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    if (recording.secondHex) await writeFuseFile(fs, "/in2", Buffer.from(recording.secondHex, "hex"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    const littleEndian = recording.name.endsWith("le");
    assert.deepEqual([6, 14].map(offset => view.getUint16(offset, littleEndian)), [1796, 7708]);
    assert.deepEqual(output, Buffer.from(recording.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

for (const recording of cases.filter(recording => recording.secondHex)) {
  test(`bundled ffmpeg retains native 16-bit alpha in ${recording.name.split("/").at(-1)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: [...recording.args.slice(0, recording.args.indexOf("/in") + 1),
        "-vf", "null", "-pix_fmt", recording.args[5]!, "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  });
}
