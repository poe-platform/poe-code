import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2, independently checked against pixel-center spherical reflections
// and exact quarter/half turns. Three GBRP frames at 3 fps in every fixture.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/v360-orientation.json.gz", import.meta.url))).toString()) as {
  name: string; size: [number, number]; args: string[]; input: string; output: string;
}[];

for (const fixture of cases) {
  it(`matches every recorded GBRP byte for v360 ${fixture.name}`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out");
    assert.equal(output.length, fixture.size[0] * fixture.size[1] * 3 * 3);
    assert.deepEqual(output, Buffer.from(fixture.output, "hex"));
    if (!fixture.name.endsWith("identity") && !fixture.name.endsWith("null-control")) assert.notDeepEqual(output, input);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
