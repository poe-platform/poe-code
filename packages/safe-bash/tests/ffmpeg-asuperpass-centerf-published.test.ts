import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-asuperpass-centerf.json" with { type: "json" };

// Full stereo PCM16 recordings from FFmpeg 7.0.2 at 8 kHz. Repacketizing
// before filtering must preserve the same state and all 960 output frames.
for (const recording of recordings) for (const packetized of [false, true]) {
  test(`bundled asuperpass ${recording.name}, ${packetized ? "32-sample packets" : "original packets"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
    const args = [...recording.args];
    if (packetized) {
      const filter = args.indexOf("-af") + 1;
      args[filter] = `asetnsamples=n=32:p=0,${args[filter]}`;
    }
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 960 * 2 * 2);
    assert.equal(output.toString("hex"), recording.expectedHex);
    assert.ok(peak > 0, "reserve runtime memory");
    assert.ok(checks > 1, "meter processing");
    assert.equal(reserved, 0);
  });
}
