import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-spectrumsynth-scale.json" with { type: "json" };

// FFmpeg 7.0.2 recordings of the same nonzero gray magnitude/phase inputs.
// Bound output to the recorded 16 audio frames: native EOF scheduling dropped
// the second input spectrum, while the runtime may drain it as well.
for (const reference of fixture.cases) {
  test(`bundled spectrumsynth decodes ${reference.scale} magnitudes`, async t => {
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
    const recorded = Buffer.from(reference.outputHex, "hex");
    assert.deepEqual(output, recorded);
    // Floating FFT checksums vary across native SIMD and WASM architectures.
    const frames = stderr.split("\n").filter(line => line.includes("] n:"))
      .map(line => line.split("] ")[1]!.split(" checksum:")[0]);
    assert.deepEqual(frames.slice(0, 16), reference.frames);
    for (const [path, hex] of Object.entries(inputs)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
    assert.ok(checks > 1, "checks CPU budget during synthesis");
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024, "accounts for bounded runtime memory");
    assert.equal(reserved, 0);
  });
}

for (const stop of ["CPU", "memory", "cancel"] as const) {
  test(`bundled logarithmic spectrumsynth honors ${stop} rejection`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error(`spectrumsynth ${stop} stopped`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) { written += bytes.length; controller.abort(reason); } },
      checkBudget() { if (stop === "CPU") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    }), error => error === reason);
    if (stop === "cancel") assert.ok(written > 0, "cancels during output");
    else assert.equal(written, 0, "rejects before output");
    assert.equal(reserved, 0);
  });
}
