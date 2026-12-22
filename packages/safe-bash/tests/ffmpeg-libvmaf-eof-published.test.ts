import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-libvmaf-eof.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 results for a four-frame primary and two-frame reference.
// Allow 0.001 score drift across libvmaf versions and floating-point implementations.
for (const fixture of reference.cases) {
  test(`bundled libvmaf honors reference EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(reference.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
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
    const input = inflateSync(Buffer.from(reference.files.in, "base64"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input.subarray(0, fixture.outputBytes));
    const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: { vmaf: number } }[];
      pooled_metrics: { vmaf: Record<string, number> };
    };
    assert.deepEqual(log.frames.map(frame => frame.frameNum), fixture.scores.map((_, index) => index));
    for (const [index, expected] of fixture.scores.entries()) {
      const actual = log.frames[index]!.metrics.vmaf;
      assert.ok(Math.abs(actual - expected) < 0.001, `frame ${index}: ${actual} != ${expected}`);
    }
    for (const [metric, expected] of Object.entries(fixture.pooled)) {
      const actual = log.pooled_metrics.vmaf[metric]!;
      assert.ok(Math.abs(actual - expected) < 0.001, `${metric}: ${actual} != ${expected}`);
    }
    const score = stderr.split("VMAF score: ")[1]?.split("\n")[0];
    assert.ok(Math.abs(Number(score) - fixture.pooled.mean) < 0.001, stderr);
    for (const [name, bytes] of Object.entries(reference.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
    assert.ok(peak > 0, "reserves runtime memory");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
