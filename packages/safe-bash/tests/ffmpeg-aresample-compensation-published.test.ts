import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: stereo doubles at 8 kHz, 256-sample frames and PTS*1.05+400.
// Both native recordings agree byte-for-byte. Repeated outputs are stored once.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-aresample-compensation.json.gz", import.meta.url))).toString()) as {
  inputHex: string; outputs: { hex: string; scalarSamples: [number, number][] }[]; cases: { args: string[]; output: number }[];
};

test("bundled aresample applies timestamp compensation controls", async t => {
  const results: Buffer[] = [];
  for (const reference of fixture.cases) {
    await t.test(reference.args[reference.args.indexOf("-af") + 1]!, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      const recording = fixture.outputs[reference.output]!;
      const expected = Buffer.from(recording.hex, "hex");
      // Native 7.0.2 built with --disable-x86asm matches Wasm at these four
      // phase-boundary samples: the C loop omits the SIMD padded final tap.
      for (const [sample, value] of recording.scalarSamples) expected.writeDoubleLE(value, sample * 8);
      assert.equal(output.length, expected.length);
      for (let offset = 0; offset < output.length; offset += 8) {
        // Native SIMD and Wasm summation may differ in their final double bits.
        assert.ok(Math.abs(output.readDoubleLE(offset) - expected.readDoubleLE(offset)) <= 1e-12,
          `sample ${offset / 8} differs from the native recording`);
      }
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      results.push(output);
    });
  }
  // async is an admission case here; each other control changes the signal.
  assert.equal(results.length, fixture.cases.length);
  assert.ok(results[0]!.equals(results[1]!));
  for (const index of [2, 4, 6, 8]) assert.ok(!results[index]!.equals(results[index + 1]!));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled timestamp compensation stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...fixture.cases[3]!.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`stop compensation: ${stop}`);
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

test("bundled timestamp compensation reserves memory before replacing output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("compensation memory exhausted");
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[3]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve() { throw reason; } }
  })), error => error === reason);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});
