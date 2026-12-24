import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-spectrumsynth-sample-rate.json" with { type: "json" };

test("bundled spectrumsynth preserves PCM while changing sample rate and timestamps", async t => {
  const outputs: Buffer[] = [];
  for (const reference of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "/in": fixture.inputHex, ...fixture.files };
    for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [...reference.args.slice(0, -1), "-frames:a", "16", "/out"],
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    // FFmpeg 7.0.2 recorded 16 audio frames. Bound that same segment:
    // EOF scheduling can otherwise drain the second input spectrum too.
    assert.equal(output.length, 512 * 2);
    assert.deepEqual(output, Buffer.from(fixture.outputHex, "hex"));
    outputs.push(output);
    // Native SIMD and WASM float FFT checksums can differ. PCM16 and selected
    // frame metadata agree, including the requested rate and its time base.
    const frames = stderr.split("\n").filter(line => line.includes(" n:"))
      .map(line => line.slice(line.indexOf(" n:") + 1).split(" checksum:")[0]);
    assert.deepEqual(frames.slice(0, 16), reference.frames);
    for (const [path, hex] of Object.entries(inputs)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
    assert.ok(checks > 1, "checks the execution budget during synthesis");
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024, "bounds and accounts for the runtime heap and buffers");
    assert.equal(reserved, 0);
  }
  assert.deepEqual(outputs[0], outputs[1]);
});

for (const failure of ["cpu", "memory", "cancel"] as const) {
  test(`bundled 16000 Hz spectrumsynth honors ${failure} limits and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const reason = new Error(`spectrumsynth ${failure} stopped`);
    let reserved = 0, writes = 0, checks = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (failure === "cancel") controller.abort(reason);
      } },
      checkBudget() { checks++; if (failure === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (failure === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }), error => error === reason);
    assert.equal(reserved, 0);
    if (failure === "cancel") assert.ok(writes > 0, "cancels during output");
    else assert.equal(writes, 0, "rejects before output");
    if (failure === "cpu") assert.equal(checks, 1, "rejects zero CPU allowance immediately");
  });
}
