import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-cas-strength.json" with { type: "json" };

for (const fixture of reference.cases) {
  test(`bundled FFmpeg matches recorded YUV444P ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    try {
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length, "accounts for live runtime and output memory");
      assert.ok(checks > 1, "checks the execution budget while running");
      assert.equal(reserved, 0, "releases runtime memory");
    } finally { await fs.destroy(); }
  });
}
