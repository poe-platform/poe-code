import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-mcdeint-qp.json" with { type: "json" };

// Two agreeing single-threaded FFmpeg 7.0.2 recordings per setting, four 32x32
// YUV420P frames. Changing qp=1 to qp=32 changes 2115 output bytes.
test("bundled extra-slow mcdeint applies the quantizer to every recorded plane and frame", async t => {
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  const outputs: Buffer[] = [];
  for (const entry of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0, writes = 0;
    const write = fs.write!;
    fs.write = async (ino, fh, offset, bytes, options) => {
      assert.ok(reserved >= input.length * 2, "frame buffers stay within admitted memory");
      writes++;
      return write(ino, fh, offset, bytes, options);
    };
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: entry.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 4 * (32 * 32 + 2 * 16 * 16));
    assert.deepEqual(output, inflateSync(Buffer.from(entry.outputDeflate, "base64")));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(writes > 0);
    assert.ok(checks > 1, "processing consults the execution budget");
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 2115);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled extra-slow mcdeint stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop extra-slow mcdeint: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
