import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-yuva444p10le.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four full-resolution planes of little-endian 10-bit samples.
for (const fixture of fixtures) {
  test(`bundled ffmpeg preserves authored 10-bit alpha: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const inputs = [["/in", fixture.inputHex], ["/in2", fixture.secondHex]] as const;
    for (const [path, hex] of inputs) {
      if (hex !== null) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "";
    let reserved = 0;
    let peakMemory = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakMemory = Math.max(peakMemory, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
    for (const [path, hex] of inputs) {
      if (hex !== null) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1, "processing checks the caller's CPU budget");
    assert.ok(peakMemory > 0, "the runtime reserves its owned memory");
    assert.equal(reserved, 0, "the runtime releases its owned memory");
  });
}
