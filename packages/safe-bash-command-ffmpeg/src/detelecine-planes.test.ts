import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/detelecine-planes.json" with { type: "json" };

// FFmpeg 7.0.2 recordings retain the downstream copy that stabilizes field ownership.
for (const fixture of cases) {
  it(`reconstructs every plane: ${fixture.name}`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/in"), input);
    const output = volume.readFileSync("/out") as Buffer;
    if (fixture.format === "rawvideo") {
      assert.ok(typeof fixture.rawHex === "string");
      assert.deepEqual(output, Buffer.from(fixture.rawHex, "hex"));
    } else {
      const lines = output.toString().trim().split("\n");
      assert.ok(lines.includes(`#tb 0: ${fixture.timebase}`), output.toString());
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)), fixture.packets);
    }
  });
}
