import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: stereo doubles narrowed to signed32 with triangular dither,
// then encoded as f64le. Both native recordings agree on every output byte.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-aresample-output-bits.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { args: string[]; outputBytes: number; sha256: string }[];
};

test("bundled aresample scales signed32 dither for the requested output precision", async t => {
  const input = Buffer.from(fixture.inputHex, "hex"), errors: number[] = [];
  for (const reference of fixture.cases) {
    await t.test(reference.args[reference.args.indexOf("-af") + 1]!, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, reference.outputBytes);
      assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
      let squaredError = 0;
      for (let offset = 0; offset < output.length; offset += 8) {
        const sample = output.readDoubleLE(offset);
        assert.equal(Number.isInteger(sample * 2 ** 31), true);
        squaredError += (sample - input.readDoubleLE(offset)) ** 2;
      }
      errors.push(Math.sqrt(squaredError / (output.length / 8)));
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
  assert.equal(errors.length, 2);
  assert.ok(Math.abs(errors[1]! / errors[0]! - 256) < 0.01);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled signed32 dither stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`stop signed32 dither: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}

for (const limit of ["CPU", "memory"]) {
  test(`bundled signed32 dither refuses output with exhausted ${limit}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const reason = new Error(`signed32 dither ${limit} exhausted`);
    let reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      checkBudget() { if (limit === "CPU") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (limit === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
    assert.equal(reserved, 0);
  });
}
