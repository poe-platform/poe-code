import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-fps-start-time.json" with { type: "json" };

// FFmpeg 7.0.2 recordings cover input/output clock boundaries after truncating
// start_time to whole microseconds. Positive offsets round identically with up/inf.
for (const entry of reference.cases) {
  for (const rounding of entry.name.includes("/up/") ? ["up", "inf"] : ["near"]) {
    test(`bundled ffmpeg truncates fps start_time: ${entry.name} (${rounding})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(reference.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: entry.args.map(arg => arg.replace("round=up", `round=${rounding}`)),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), entry.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
