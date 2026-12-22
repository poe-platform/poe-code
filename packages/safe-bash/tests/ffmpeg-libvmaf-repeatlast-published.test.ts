import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/libvmaf-xml.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 scores for four primary frames and
// two reference frames at 4 fps. These inputs share the XML fixture's pixels.
// Bundled libvmaf 3.0.0 scores may differ by less than 0.001.
for (const repeatlast of [undefined, 1, 0]) {
  test(`bundled libvmaf separates output from scoring with repeatlast=${repeatlast ?? "default"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const primary = inflateSync(Buffer.from(fixture.files.in, "base64"));
    const reference = inflateSync(Buffer.from(fixture.files.in2, "base64")).subarray(0, 2 * 128 * 128 * 3 / 2);
    await writeFuseFile(fs, "/in", primary);
    await writeFuseFile(fs, "/in2", reference);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args.map(arg => arg.replace("log_fmt=xml", "log_fmt=json")
        + (arg.includes("libvmaf=") && repeatlast !== undefined ? `:repeatlast=${repeatlast}` : "")),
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
    assert.equal(primary.length, 4 * 128 * 128 * 3 / 2);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), primary);
    const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: { vmaf: number } }[];
    };
    const scores = repeatlast === 0 ? [97.428600, 100] : [97.428600, 97.049174, 6.590274, 4.786540];
    assert.deepEqual(log.frames.map(frame => frame.frameNum), scores.map((_, index) => index));
    for (const [index, score] of scores.entries()) {
      assert.ok(Math.abs(log.frames[index]!.metrics.vmaf - score) < 0.001,
        `frame ${index}: ${log.frames[index]!.metrics.vmaf} != ${score}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), primary);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), reference);
    assert.ok(peak > 0, "reserves runtime memory");
    assert.ok(checks > 1, "checks the execution budget while running");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
