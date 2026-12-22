import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-estdif-rslope.json" with { type: "json" };

it("bundled estdif traces edges with the configured slope radius through the final frame", async () => {
  const input = Buffer.from(fixture.inputBase64, "base64");
  const outputs: Uint8Array[] = [];
  // Every frame digest is recorded from single-thread FFmpeg 7.0.2.
  for (const { args, frameSha256 } of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    let stderr = "", reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      const frameSize = fixture.width * fixture.height;
      assert.equal(output.length, frameSize * frameSha256.length);
      for (const [index, digest] of frameSha256.entries()) {
        assert.equal(createHash("sha256").update(output.subarray(index * frameSize, (index + 1) * frameSize)).digest("hex"), digest);
      }
      assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
      assert.equal(reserved, 0);
      outputs.push(output);
    } finally { await fs.destroy(); }
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 1118);
});
