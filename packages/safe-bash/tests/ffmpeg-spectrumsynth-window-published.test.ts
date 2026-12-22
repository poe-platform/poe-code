import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-spectrumsynth-window.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: nonzero 16x16 magnitude/phase spectra, overlap=0.
// Bound the recorded 512-sample segment explicitly: the current runtime can
// also drain the second spectrum at EOF, which the native recording omitted.
for (const window of ["rect", "hann"] as const) {
  test(`bundled spectrumsynth applies the ${window} synthesis window`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "/in": fixture.inputHex, ...fixture.files };
    for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        ...fixture.args.slice(0, -1).map(arg => arg.replace("win_func=rect", `win_func=${window}`)),
        "-frames:a", "16", "/out"
      ],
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
    const expected = Buffer.from(fixture.expected[window], "hex");
    assert.equal(output.length, 512 * 2);
    // Native SIMD and WASM FFT rounding can move PCM16 by one quantization unit.
    for (let offset = 0; offset < expected.length; offset += 2) {
      assert.ok(Math.abs(output.readInt16LE(offset) - expected.readInt16LE(offset)) <= 1,
        `${window} sample ${offset / 2} differs from the recorded window weighting`);
    }
    const frames = stderr.split("\n").filter(line => line.includes(" n:"))
      .map(line => line.slice(line.indexOf(" n:") + 1).split(" checksum:")[0]);
    assert.deepEqual(frames.slice(0, 16), fixture.frames);
    for (const [path, hex] of Object.entries(inputs)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled Hann spectrumsynth honors ${stop} limits and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const reason = new Error(`spectrumsynth window ${stop} stopped`);
    let reserved = 0, writes = 0, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        ...fixture.args.slice(0, -1).map(arg => arg.replace("win_func=rect", "win_func=hann")),
        "pipe:1"
      ],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { checks++; if (stop === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(reserved, 0);
    if (stop === "cancel") assert.ok(writes > 0, "cancels after synthesis produces audio");
    else assert.equal(writes, 0, "rejects before output");
    if (stop === "cpu") assert.equal(checks, 1, "rejects a zero CPU allowance immediately");
  });
}
