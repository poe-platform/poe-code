import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/colorspace-depth.json" with { type: "json" };

for (const { case: recording, reference } of recordings) {
  it(`matches recorded ${recording.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(recording.inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: recording.limits }), {
      command: "ffmpeg", args: recording.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    if (reference.expectedHex !== null) {
      assert.equal(output.length, recording.width * recording.height * recording.frameCount * 6);
      assert.deepEqual(output, Buffer.from(reference.expectedHex, "hex"));
      // Inspect every full-depth sample, including non-neutral chroma in both planes.
      const input = Buffer.from(recording.inputHex, "hex");
      for (let sample = 0; sample < input.length; sample++) {
        assert.equal(output.readUInt16LE(sample * 2), input[sample]! * 2 ** (reference.positions.depth - 8));
      }
    } else {
      const lines = output.toString().trim().split("\n");
      assert.ok(lines.includes(`#tb 0: ${reference.timebase}`));
      const packets = lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number));
      assert.deepEqual(packets, reference.packets);
    }
  });
}

for (const { case: recording, reference } of recordings.filter(recording => recording.reference.expectedHex !== null)) {
  it(`negotiates ${recording.options.format} without an explicit output pixel format`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(recording.inputHex, "hex") });
    const args = [...recording.args];
    args.splice(args.indexOf("-pix_fmt"), 2);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(reference.expectedHex!, "hex"));
  });
}
