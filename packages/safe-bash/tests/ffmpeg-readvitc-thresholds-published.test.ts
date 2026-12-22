import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-readvitc-thresholds.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs: sync pulses at 35/210 decode only when
// both thresholds admit them. Rejected pulses must not leave a tc_str key.
for (const fixture of fixtures) {
  for (const frames of [1, 32]) test(`bundled readvitc respects ${fixture.name} across ${frames} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.concat(Array(frames).fill(inflateSync(Buffer.from(fixture.input, "base64"))));
    const expected = Buffer.concat(Array(frames).fill(inflateSync(Buffer.from(fixture.expected, "base64"))));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { memoryBytes: 64 * 1024 * 1024 } }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(stderr.split("\n")
      .filter(line => line.includes("lavfi.readvitc."))
      .map(line => line.slice(line.indexOf("lavfi.readvitc."))), Array(frames).fill(fixture.metadata).flat());
    assert.ok(peak > 0);
    assert.ok(peak < 65 * 1024 * 1024, "scanning fits the fixed memory ceiling and transport allowance");
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
