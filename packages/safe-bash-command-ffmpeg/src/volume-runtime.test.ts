import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./volume-runtime-cases.json" with { type: "json" };

// Exact dyadic samples recorded with FFmpeg 5.1.4 and independently checked
// against n7.0.2 af_volume.c, including commands delivered during timeline bypass.
for (const fixture of cases) {
  it(`retains volume runtime state: ${fixture.name}`, async () => {
    const input = Buffer.alloc(fixture.input.length * 8);
    fixture.input.forEach((value, index) => input.writeDoubleLE(value, index * 8));
    const fs = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", fixture.filter, "-f", "f64le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    }, fs);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.alloc(fixture.expected.length * 8);
    fixture.expected.forEach((value, index) => expected.writeDoubleLE(value, index * 8));
    assert.deepEqual(fs.readFileSync("/out"), expected);
  });
}
