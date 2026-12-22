import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import references from "./fixtures/ffmpeg-sinc-kaiser.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16: explicit beta, automatic beta, and att=80.
for (const { source, hex } of references) {
  test(`bundled sinc matches the recorded Kaiser response: ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", source, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout for file output"); } },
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
    assert.equal(output.length, 64 * 2);
    assert.deepEqual(output, Buffer.from(hex, "hex"));
    if (source.includes("beta=5")) assert.equal(output.readInt16LE(0), 23);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["memory", "cpu"]) {
  test(`bundled sinc propagates ${stop} rejection before writing coefficients`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error(`sinc ${stop} budget exhausted`);
    let reserved = 0, reservations = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", references[0]!.source,
        "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("output after budget rejection"); } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "cpu" && reserved > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes > 0);
        reservations++;
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.ok(reservations > 0);
    assert.equal(reserved, 0);
    await assert.rejects(readFuseFile(fs, "/out"));
  });
}
