import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/libvmaf-xml.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 pooling cases use these same inputs.
test("bundled libvmaf selects minimum pooling without changing frames or pixels", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const [name, bytes] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
  }
  const reports = [];
  for (const pool of ["mean", "min"] as const) {
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-y", ...fixture.args.map(arg => arg.includes("libvmaf=")
        ? arg.replace("log_fmt=xml", "log_fmt=json") + ":pool=" + pool : arg)],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.files.in, "base64")));
    const report = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: Record<string, number> }[];
      pooled_metrics: Record<string, Record<string, number>>;
    };
    reports.push(report);
    assert.deepEqual(report.frames.map(frame => frame.frameNum), [0, 1, 2, 3]);
    const scores = report.frames.map(frame => frame.metrics.vmaf!);
    for (const [index, expected] of fixture.frames.entries()) {
      assert.ok(Math.abs(scores[index]! - expected.metrics.vmaf) < 0.0001, `frame ${index}`);
    }
    const scoreLines = stderr.split("\n").filter(line => line.includes("VMAF score: "));
    assert.equal(scoreLines.length, 1, stderr);
    const score = Number(scoreLines[0]!.split("VMAF score: ")[1]);
    const pooled = pool === "min" ? Math.min(...scores) : scores.reduce((sum, value) => sum + value, 0) / scores.length;
    assert.ok(Math.abs(score - pooled) < 0.0001, `${pool}: ${score} != ${pooled}`);
    assert.ok(Math.abs(score - fixture.pooled_metrics.vmaf[pool]) < 0.0001, `${pool}: ${score}`);
  }
  assert.deepEqual(reports[1]!.frames, reports[0]!.frames);
  assert.deepEqual(reports[1]!.pooled_metrics, reports[0]!.pooled_metrics);
  for (const [name, bytes] of Object.entries(fixture.files)) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), inflateSync(Buffer.from(bytes, "base64")));
  }
});
