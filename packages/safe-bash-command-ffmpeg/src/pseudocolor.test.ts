import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// All frames recorded with FFmpeg 7.0.2, across every index plane and three opacities.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/pseudocolor-opacity.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expected: string;
}[];

for (const fixture of cases) {
  it(`matches ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expected, "hex"));
    for (const [path, input] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), input);
  });
}
