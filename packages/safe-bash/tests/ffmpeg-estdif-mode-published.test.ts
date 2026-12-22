import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-estdif-mode.json" with { type: "json" };

// Two single-thread FFmpeg 7.0.2 recordings agree on every frame digest.
for (const { mode, args, frameSha256 } of fixture.cases) {
  test(`bundled estdif mode=${mode} matches every recorded frame through EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    const frameBytes = fixture.width * fixture.height;
    assert.equal(output.length, frameSha256.length * frameBytes);
    for (const [index, expected] of frameSha256.entries()) {
      const frame = output.subarray(index * frameBytes, (index + 1) * frameBytes);
      assert.equal(createHash("sha256").update(frame).digest("hex"), expected, `frame ${index}`);
      const inputOffset = Math.floor(index / (mode + 1)) * frameBytes;
      const field = mode === 0 ? 0 : index % 2;
      for (let y = field; y < fixture.height; y += 2) {
        const offset = y * fixture.width;
        assert.deepEqual(Buffer.from(frame.subarray(offset, offset + fixture.width)),
          input.subarray(inputOffset + offset, inputOffset + offset + fixture.width));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
