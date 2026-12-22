import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/detelecine-start.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, independently checked by field ownership. Keep the
// downstream copy: it takes ownership before native detelecine reuses buffers.
for (const { name, args, inputHex, limits, rawHex, timebase, packets } of cases) {
  it(`matches recorded start-frame cadence: ${name}`, async () => {
    const input = Buffer.from(inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/in"), input);
    const output = volume.readFileSync("/out") as Buffer;
    if (rawHex !== null) {
      assert.equal(output.toString("hex"), rawHex);
    } else {
      const lines = output.toString().trim().split("\n");
      assert.ok(lines.includes(`#tb 0: ${timebase}`), output.toString());
      assert.deepEqual(lines.filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(Number)), packets);
    }
  });
}
