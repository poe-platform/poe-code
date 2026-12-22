import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-aresample-rmvol.json" with { type: "json" };

// Eight six-channel double frames and recorded FFmpeg 7.0.2 stereo output.
for (const fixture of reference.cases) {
  test(`bundled aresample accepts ${fixture.args[12]} with ${fixture.args[14]} output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let aliasOutput: Buffer | undefined;
    for (const spelling of ["rmvol", "rematrix_volume"]) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args.map(arg => arg.replace("rmvol=", `${spelling}=`)),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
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
      const expected = Buffer.from(fixture.outputHex, "hex");
      assert.equal(output.length, expected.length);
      if (fixture.args[14] === "s16le") assert.deepEqual(output, expected);
      else for (let offset = 0; offset < output.length; offset += 8) {
        // Native SIMD and Wasm summation can differ in the final double bits.
        assert.ok(Math.abs(output.readDoubleLE(offset) - expected.readDoubleLE(offset)) <= 1e-15,
          `sample ${offset / 8} differs from the native recording`);
      }
      if (aliasOutput) assert.deepEqual(output, aliasOutput, "both spellings use the same gain processing");
      else aliasOutput = output;
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    }
  });
}

for (const value of ["bad", "1001"]) {
  test(`bundled aresample rejects rmvol=${value} before replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    const existing = Buffer.from("existing output");
    await writeFuseFile(fs, "/out", existing);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: reference.cases[0]!.args.map(arg => arg.replace("rmvol=1", `rmvol=${value}`)),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), existing);
  });
}

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled aresample rmvol honors ${stop} limits`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    const existing = Buffer.from("existing output");
    await writeFuseFile(fs, "/out", existing);
    const controller = new AbortController(), reason = new Error(`stop rmvol: ${stop}`);
    let reserved = 0, writes = 0;
    const args = stop === "cancel"
      ? ["-stream_loop", "-1", ...reference.cases[2]!.args.slice(0, -1), "pipe:1"]
      : reference.cases[2]!.args;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "cancel" ? 1 : 0);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), existing);
  });
}
