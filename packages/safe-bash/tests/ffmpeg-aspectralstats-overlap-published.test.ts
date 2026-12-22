import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-aspectralstats-overlap.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: 192 mono samples at 8 kHz. The overlap and window
// size change both metadata cadence and the samples measured in each window.
for (const reference of cases) {
  test(`bundled aspectralstats ${reference.name} preserves PCM and complete spectral metadata`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), reference.outputHex);
    const actual = new TextDecoder().decode(await readFuseFile(fs, "/tags")).trimEnd().split("\n");
    const expected = reference.tags.trimEnd().split("\n");
    assert.equal(actual.length, expected.length);
    for (const [index, line] of expected.entries()) {
      if (!line.startsWith("lavfi.aspectralstats.")) {
        assert.equal(actual[index], line);
        continue;
      }
      const [key, value] = line.split("=");
      const [actualKey, actualValue] = actual[index]!.split("=");
      assert.equal(actualKey, key);
      // Native SIMD and WASM FFT accumulation may differ in the final printed digit.
      const tolerance = Math.max(Math.abs(Number(value)) * 0.000002, 1e-12);
      assert.ok(Math.abs(Number(actualValue) - Number(value)) <= tolerance,
        `${actual[index]} differs from ${line}`);
    }
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "budget", "memory"]) {
  test(`bundled aspectralstats overlap honors ${stop} limits and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(cases[0]!.inputHex, "hex"));
    const controller = new AbortController(), reason = new Error(`stop spectral overlap: ${stop}`);
    let reserved = 0, writes = 0, reservations = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", "aspectralstats=win_size=64:measure=mean+variance:overlap=0.25", "-f", "s16le", "pipe:1"],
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
      memoryBudget: { reserve(bytes) {
        reservations++;
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.ok(reservations > 0);
    if (stop === "memory") assert.equal(writes, 0);
    else assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
