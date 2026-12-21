import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "./fixtures/ffmpeg-v360-reset-rot.json" with { type: "json" };

// FFmpeg 7.0.2: three 16x8 GBRP frames at 3 fps, independently checked against
// exact quarter/half-width pixel shifts. Commands enter at frames 1 and 2.
test("bundled v360 accumulates runtime yaw unless reset_rot is enabled", async t => {
  const input = inflateSync(Buffer.from(recording.input, "base64"));
  const outputs: Buffer[] = [];
  for (const fixture of recording.cases) {
    await t.test(fixture.name, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 16 * 8 * 3 * 3);
      assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      outputs.push(output);
    });
  }
  assert.equal(outputs.length, 2);
  const frameBytes = 16 * 8 * 3;
  assert.deepEqual(outputs[0]!.subarray(0, frameBytes * 2), outputs[1]!.subarray(0, frameBytes * 2));
  assert.notDeepEqual(outputs[0]!.subarray(frameBytes * 2), outputs[1]!.subarray(frameBytes * 2));
});
