import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 YUV444P output: two frames, every 8-bit luma value.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/pseudocolor-thresholds.json.gz", import.meta.url))).toString()) as {
  input: string; args: string[]; outputs: Record<string, string>;
};

for (const [preset, expected] of Object.entries(fixture.outputs)) {
  it(`matches every YUV plane and frame for ${preset} with both preset aliases`, async () => {
    for (const alias of ["p", "preset"]) {
      const input = Buffer.from(fixture.input, "hex");
      const volume = Volume.fromJSON({ "/in": input });
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = `pseudocolor=${alias}=${preset}`;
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
    }
  });
}
