import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four textured YUV444P frames and two radius-map frames.
// Both EOF stop modes must emit exactly two transformed frames at 8, 16 and 32 pixels square.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/varblur-stop.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expected: string }[];

for (const fixture of cases) {
  it(`matches all recorded bytes for ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [`/${name}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expected);
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}
