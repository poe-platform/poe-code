import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-w3fdif-filter.json" with { type: "json" };

test("bundled w3fdif selects simple and complex reconstruction coefficients", async () => {
  const input = Buffer.from(fixture.inputBase64, "base64");
  const frameBytes = fixture.width * fixture.height;
  const outputs: Uint8Array[] = [];
  // Recorded single-thread FFmpeg 7.0.2 digests cover every frame, including drain.
  for (const { args, frameSha256 } of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    let stderr = "", reserved = 0, checks = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, frameBytes * frameSha256.length);
      for (const [index, expected] of frameSha256.entries()) {
        const frame = output.subarray(index * frameBytes, (index + 1) * frameBytes);
        assert.equal(createHash("sha256").update(frame).digest("hex"), expected, `frame ${index}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases runtime memory");
      outputs.push(output);
    } finally { await fs.destroy(); }
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 1938);
});
