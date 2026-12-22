import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-cropdetect-edges.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: four stationary gray frames; mestimate emits three with motion data.
for (const sample of reference) for (const fixture of sample.cases) {
  test(`bundled cropdetect ${fixture.mode} thresholds at ${sample.size}x${sample.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(sample.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "verbose", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", `${sample.size}x${sample.size}`, "-framerate", "4", "-i", "/in", "-vf", fixture.filter,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const frames = fixture.reports.length;
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input.subarray(0, frames * sample.size ** 2));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const lines = stderr.split("\n");
    assert.deepEqual(lines.filter(line => line.includes("crop=")).map(line => line.slice(line.indexOf("x1:"))), fixture.reports);
    const keys = ["x1", "x2", "y1", "y2", "w", "h", "x", "y"];
    const metadata = keys.map((key, i) => `lavfi.cropdetect.${key}=${fixture.rectangle[i]}`);
    metadata.push("lavfi.cropdetect.limit=0.094118");
    assert.deepEqual(lines.filter(line => line.includes("lavfi.cropdetect.")).map(line => line.slice(line.indexOf("lavfi.cropdetect."))),
      Array.from({ length: frames }, () => metadata).flat());
    assert.deepEqual(lines.filter(line => line.includes("] frame:")).map(line => line.slice(line.indexOf("] ") + 2)),
      Array.from({ length: frames }, (_, n) => `frame:${n}    pts:${n}       pts_time:${n / 4}`));
    assert.equal(lines.filter(line => line.includes("Cannot detect: no motion vectors available")).length,
      fixture.mode === "absent" ? frames : 0);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "budget", "diagnostics"]) {
  test(`bundled motion-guided edge scans honor ${stop} limits`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const sample = reference[0]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(sample.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop cropdetect edges: ${stop}`);
    let stderr = "", reserved = 0, reports = 0;
    const execution = Promise.resolve(createFfmpegCommand(stop === "diagnostics"
      ? { limits: { maxOutputBytes: 2048 } } : {}).execute({
      command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "info", "-stream_loop", "-1",
        "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "24x24", "-framerate", "4", "-i", "/in",
        "-vf", sample.cases[3]!.filter, "-f", "null", "-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) {
        const text = new TextDecoder().decode(bytes);
        stderr += text;
        if (text.includes("crop=")) {
          reports++;
          assert.ok(reserved > 0);
          if (stop === "cancel") controller.abort(reason);
        }
      } },
      checkBudget() { if (stop === "budget" && reports > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }));
    if (stop === "diagnostics") {
      assert.notEqual((await execution).exitCode, 0);
      assert.ok(stderr.includes("Media output limit exceeded"), stderr);
      assert.ok(Buffer.byteLength(stderr) <= 2048 + 128);
    } else {
      await assert.rejects(execution, error => error === reason);
      assert.equal(reports, 1);
    }
    assert.ok(reports > 0);
    assert.equal(reserved, 0);
  });
}
