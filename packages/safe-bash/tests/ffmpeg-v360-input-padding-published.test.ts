import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-v360-input-padding.json" with { type: "json" };

// FFmpeg 7.0.2: three gray frames per case, with 16-, 20- and 24-pixel cube
// faces. Paired zero-padding controls preserve the input; padding insets each
// input face without changing the output grid or frame count.
for (const recording of recordings) {
  for (const fixture of recording.cases) {
    test(`bundled v360 input padding matches native bytes: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(recording.input, "base64"));
      const expected = inflateSync(Buffer.from(fixture.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      let reserved = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, recording.width * recording.height * recording.frames);
      assert.deepEqual(output, expected);
      if (fixture.active) assert.notDeepEqual(output, input);
      else assert.deepEqual(output, input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
