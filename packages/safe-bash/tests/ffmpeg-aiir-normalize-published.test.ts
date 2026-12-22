import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-aiir-normalize.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 stereo PCM16, including the full recursive tail.
// B=[0.5, 0.25], A=[1, -0.5]: normalization scales B by 2/3 for DC unity.
for (const { option, args } of recorded.cases) {
  test(`bundled aiir matches recorded digital normalization: ${option}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recorded.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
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
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2052);
    assert.equal(output.readInt16LE(0), option === "control" ? -2754 : -1836);
    assert.equal(output.readInt16LE(2), option === "control" ? -2754 : -1836);
    assert.deepEqual(output, Buffer.from(option === "control" ? recorded.controlHex : recorded.normalizedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
