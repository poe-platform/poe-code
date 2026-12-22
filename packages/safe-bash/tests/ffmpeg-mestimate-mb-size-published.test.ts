import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-mestimate-mb-size.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: six 32x32 YUV420P frames, exhaustive search radius 4.
// codecview exposes the 4x4 and 2x2 vector grids produced by mb_size=8 and 16.
test("bundled mestimate changes the rendered vector grid with mb_size", async t => {
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  const outputs: Buffer[] = [];
  for (const { args, output: expected } of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 32 * 32 * 3 / 2 * 5);
    assert.deepEqual(output, inflateSync(Buffer.from(expected, "base64")));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, i) => count + Number(byte !== outputs[1]![i]), 0), 1282);
});
