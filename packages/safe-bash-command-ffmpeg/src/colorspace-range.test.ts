import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/colorspace-range.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, checked against the independent fixed-point range model.
for (const recording of recordings) {
  it(`matches every Y/U/V sample and packet in ${recording.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(recording.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: recording.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out");
    if (recording.expectedHex !== null) {
      assert.deepEqual(output, Buffer.from(recording.expectedHex, "hex"));
    } else {
      const lines = output.toString().trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
      assert.deepEqual(lines.filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(value => Number(value.trim()))), recording.packets);
    }
  });
}
