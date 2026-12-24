import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-spectrumsynth-orientation.json" with { type: "json" };

// FFmpeg 7.0.2 recordings of nonzero 16x16 magnitude and phase spectra.
// Limit output to the recorded 512 samples: native EOF scheduling dropped
// the second input frame, while the corrected runtime consumes both frames.
// Float FFT checksums vary across architectures; PCM16 and frame metadata agree.
for (const orientation of ["vertical", "horizontal"] as const) {
  test(`bundled spectrumsynth reads ${orientation} frequency bins`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = { "/in": fixture.inputHex, ...fixture.files };
    for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        ...fixture.args.slice(0, -1).map(arg => arg.replace("orientation=vertical", `orientation=${orientation}`)),
        "-t", "0.064", "/out"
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expected[orientation].hex, "hex"));
    const frames = stderr.split("\n").filter(line => line.includes("] n:"))
      .map(line => line.split("] ")[1]!.split(" checksum:")[0]);
    assert.deepEqual(frames.slice(0, 16), fixture.expected[orientation].frames);
    for (const [path, hex] of Object.entries(inputs)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak < 513 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["CPU", "memory", "cancel"] as const) {
  test(`bundled spectrumsynth honors ${stop} rejection and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error(`spectrumsynth ${stop} stopped`);
    let reserved = 0, written = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: [
        ...fixture.args.slice(0, -1).map(arg => arg.replace("orientation=vertical", "orientation=horizontal")),
        "pipe:1"
      ],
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
