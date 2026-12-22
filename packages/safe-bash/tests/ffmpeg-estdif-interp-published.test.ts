import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-estdif-interp.json" with { type: "json" };

test("bundled estdif selects four-point and two-point interpolation through the final frame", async t => {
  const outputs: Uint8Array[] = [];
  const input = Buffer.from(recorded.inputBase64, "base64");
  const frameSize = recorded.width * recorded.height;
  // Per-frame digests come from matching single-thread FFmpeg 7.0.2 recordings.
  for (const { args, frameSha256 } of recorded.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, frameSize * frameSha256.length);
    assert.deepEqual(frameSha256.map((_, frame) =>
      createHash("sha256").update(output.subarray(frame * frameSize, (frame + 1) * frameSize)).digest("hex")), frameSha256);
    for (let frame = 0; frame < frameSha256.length; frame++) {
      for (let row = 0; row < recorded.height; row += 2) {
        const start = frame * frameSize + row * recorded.width;
        assert.deepEqual(Buffer.from(output.subarray(start, start + recorded.width)), input.subarray(start, start + recorded.width));
      }
    }
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 1947);
});
