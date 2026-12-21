import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: four main frames at 4 fps and four mattes at 3 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/alphamerge-sync.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expectedHex: string }[];

for (const fixture of cases) {
  it(`matches every recorded byte for ${fixture.name}`, async () => {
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
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expectedHex, "hex"));
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}
