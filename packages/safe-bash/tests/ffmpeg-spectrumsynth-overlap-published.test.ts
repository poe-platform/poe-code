import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-spectrumsynth-overlap.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: paired nonzero 16x16 gray spectra, rectangular windows.
// The recording stops after the first spectrum: 512 samples without overlap,
// 256 with half overlap. Bound that interval explicitly because EOF scheduling
// can also drain the second spectrum. No native reference processes run in tests.
for (const reference of cases) {
  test(`bundled spectrumsynth ${reference.name} matches recorded overlap-add PCM and timing`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    for (const [path, hex] of Object.entries(reference.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [...reference.args.slice(0, -1), "-frames:a", String(reference.frames.length), "/out"],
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
    assert.equal(output.length, reference.outputHex.length / 2);
    assert.equal(output.toString("hex"), reference.outputHex);
    const frames = stderr.split("\n").filter(line => line.includes("Parsed_ashowinfo_"))
      .map(line => line.slice(line.indexOf("] ") + 2).split(" checksum:")[0]);
    // The filter may run ahead of the output frame limit. Floating FFT checksums
    // differ across architectures; retain the recorded PCM16 bytes and timing.
    assert.deepEqual(frames.slice(0, reference.frames.length), reference.frames);
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), reference.inputHex);
    for (const [path, hex] of Object.entries(reference.files)) {
      assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
    }
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cpu", "memory", "cancel"]) {
  test(`bundled spectrumsynth overlap honors ${stop} limits and releases memory`, async t => {
    const reference = cases[1]!;
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    for (const [path, hex] of Object.entries(reference.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error(`stop spectrumsynth: ${stop}`);
    let reserved = 0, sawFrame = false;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) {
        if (new TextDecoder().decode(bytes).includes("Parsed_ashowinfo_")) {
          sawFrame = true;
          if (stop === "cancel") controller.abort(reason);
        }
      } },
      checkBudget() { if (stop === "cpu") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory" && reserved + bytes > 64) throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(reserved, 0);
    if (stop === "cancel") assert.equal(sawFrame, true);
    else {
      assert.equal(sawFrame, false);
      await assert.rejects(readFuseFile(fs, "/out"));
    }
  });
}
