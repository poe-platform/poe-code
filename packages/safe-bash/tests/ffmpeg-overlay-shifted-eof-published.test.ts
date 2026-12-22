import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-shifted-eof.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: ten main and five opaque secondary frames at 4 fps.
// Include every CRC, including uncovered main frames before a delayed secondary.
for (const fixture of reference.cases) {
  for (const option of ["eof_action=endall", "shortest=1"]) {
    it(`bundled overlay ${option} matches shifted EOF recording: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const files = { "/in": Buffer.from(reference.inputHex, "hex"), "/in2": Buffer.from(reference.secondHex, "hex") };
      for (const [path, bytes] of Object.entries(files)) await writeFuseFile(fs, path, bytes);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args.map(arg => arg.replace("eof_action=endall", option)),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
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
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.expected);
      for (const [path, bytes] of Object.entries(files)) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
      assert.ok(checks > 0);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
}
