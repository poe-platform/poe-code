import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cutoffs from "./fixtures/ffmpeg-sinc-cutoffs.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16, including the padding after the FIR response.
for (const { source, hex } of cutoffs) {
  for (const frameOptions of ["", ":n=37"]) {
    test(`bundled sinc composes cutoff responses: ${source}${frameOptions}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", source + frameOptions,
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout for file output"); } },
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
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(hex, "hex"));
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
}
