import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-estdif-deint.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: four 32x32 grayscale frames, including EOF drain.
for (const { deint, args, frameSha256 } of reference.cases) {
  test(`bundled estdif deint=${deint} matches recorded progressive input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(reference.inputHex, "hex");
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frameSha256.length * 1024);
      for (const [frame, expected] of frameSha256.entries()) {
        assert.equal(createHash("sha256").update(output.subarray(frame * 1024, (frame + 1) * 1024)).digest("hex"), expected);
      }
      if (deint === 1) assert.deepEqual(output, input);
      else assert.equal(output.reduce((count, byte, index) => count + Number(byte !== input[index]), 0), 2044);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
