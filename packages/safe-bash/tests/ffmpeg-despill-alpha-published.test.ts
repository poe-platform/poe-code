import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-despill-alpha.json" with { type: "json" };

// Two-frame RGBA recordings from FFmpeg 7.0.2, identical across two native runs.
for (const fixture of fixtures) {
  const alpha = fixture.args[fixture.args.indexOf("-vf") + 1] === "despill=alpha=1";
  for (const control of alpha ? [false] : [false, true]) {
    test(`bundled ${control ? "null control" : "despill"}: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = gunzipSync(Buffer.from(fixture.input, "base64"));
      const expected = control ? input : gunzipSync(Buffer.from(fixture.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      if (control) args[args.indexOf("-vf") + 1] = "null";
      let stderr = "";
      let reserved = 0;
      let peakReserved = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peakReserved = Math.max(peakReserved, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      if (!control) {
        let changedAlpha = 0;
        for (let offset = 3; offset < output.length; offset += 4) {
          changedAlpha += Number(output[offset] !== input[offset]);
        }
        assert.equal(changedAlpha, alpha ? input.length / 4 : 0);
      }
      assert.ok(checks > 1, "processing checks the caller's execution budget");
      assert.ok(peakReserved >= 512 * 1024 * 1024, "frame and scratch storage fit within the reserved worker heap");
      assert.equal(reserved, 0, "worker memory is released");
    });
  }
}
