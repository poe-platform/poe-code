import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recording from "./fixtures/detelecine-zero.json" with { type: "json" };

// FFmpeg 7.0.2 recordings use copy to retain pixels before output slots are
// reused. Pattern 203 selects the fields of 23 but keeps all three timing digits.
for (const { name, args, rawHex, timebase, packets } of recording.cases) {
  it(`matches recorded ${name}`, async () => {
    const input = Buffer.from(recording.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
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
      assert.deepEqual(lines.filter(line => !line.startsWith("#"))
        .map(line => line.split(",").map(value => Number(value.trim()))), packets);
    }
  });
}
