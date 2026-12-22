import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-libvmaf-neg.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 / libvmaf 2.3.0 output. The pinned libvmaf 3.0.0
// differs by 0.000017 in the baseline score; NEG retains the recorded score.
for (const reference of fixture.cases) {
  test(`bundled libvmaf selects its scoring model: ${reference.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, "/" + name, inflateSync(Buffer.from(bytes, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
      inflateSync(Buffer.from(fixture.files.in, "base64")));
    const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/stats"))) as {
      frames: { frameNum: number; metrics: Record<string, number> }[];
    };
    assert.deepEqual(log.frames.map(frame => frame.frameNum), reference.frames.map(frame => frame.frameNum));
    for (const [index, expected] of reference.frames.entries()) {
      const actual = log.frames[index]!.metrics;
      // NEG must expose the _egl_1 features, not silently use the default model.
      assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected.metrics).sort());
      for (const [metric, score] of Object.entries(expected.metrics)) {
        assert.ok(Math.abs(actual[metric]! - score) < 0.0001,
          `frame ${expected.frameNum} ${metric}: ${actual[metric]} != ${score}`);
      }
    }
    for (const [name, bytes] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)),
        inflateSync(Buffer.from(bytes, "base64")));
    }
  });
}
