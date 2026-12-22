import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-w3fdif-parity.json" with { type: "json" };

// Recorded single-thread FFmpeg 7.0.2 frames include the final drained frame.
test("bundled w3fdif retains the selected parity and matches native reconstructed rows", async () => {
  const input = Buffer.from(reference.inputHex, "hex");
  const frameBytes = reference.width * reference.height;
  const outputs: Buffer[] = [];
  for (const { parity, args, frameSha256 } of reference.cases) {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, checks = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frameBytes * reference.frames);
      for (let frame = 0; frame < reference.frames; frame++) {
        const pixels = output.subarray(frame * frameBytes, (frame + 1) * frameBytes);
        assert.equal(createHash("sha256").update(pixels).digest("hex"), frameSha256[frame], `parity ${parity}, frame ${frame}`);
        for (let row = parity; row < reference.height; row += 2) {
          const start = frame * frameBytes + row * reference.width;
          assert.deepEqual(output.subarray(start, start + reference.width), input.subarray(start, start + reference.width));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases runtime memory");
      outputs.push(output);
    } finally { await fs.destroy(); }
  }
  assert.equal(outputs[0]!.reduce((different, byte, index) => different + Number(byte !== outputs[1]![index]), 0), 4075);
});
