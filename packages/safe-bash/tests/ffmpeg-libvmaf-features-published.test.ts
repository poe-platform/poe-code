import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-libvmaf-features.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 metrics for four authored YUV420P frames.
for (const fixture of reference.cases) {
  test(`bundled libvmaf selects quality features and preserves pixels: ${fixture.name}`, async t => {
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(reference.files.in, "base64")));
    const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: Record<string, number> }[];
    };
    assert.deepEqual(log.frames.map(frame => frame.frameNum), fixture.frames.map(frame => frame.frameNum));
    for (const [index, expected] of fixture.frames.entries()) {
      const actual = log.frames[index]!.metrics;
      for (const [metric, score] of Object.entries(expected.metrics)) {
        assert.ok(Math.abs(actual[metric]! - score) < 0.0001,
          `frame ${expected.frameNum} ${metric}: ${actual[metric]} != ${score}`);
      }
      for (const metric of ["psnr_y", "psnr_cb", "psnr_cr", "float_ssim"]) {
        assert.equal(Object.hasOwn(actual, metric), Object.hasOwn(expected.metrics, metric), metric);
      }
    }
    for (const [name, bytes] of Object.entries(reference.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
    }
    assert.ok(peak > 0, "reserves runtime memory");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
