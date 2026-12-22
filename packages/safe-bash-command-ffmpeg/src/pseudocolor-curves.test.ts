import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: two 16x16 YUV444P frames, each covering all 256 luma values.
// The second frame rotates the luma ramp by 17; U=96 and V=160 throughout.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/pseudocolor-curves.json.gz", import.meta.url))).toString()) as {
  input: string; cases: { name: string; args: string[]; expected: string }[];
};

for (const { name, args, expected } of fixture.cases) {
  it(`matches all planes and frames of ${name}`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 16 * 16 * 3 * 2);
    assert.deepEqual(output, Buffer.from(expected, "hex"));
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
