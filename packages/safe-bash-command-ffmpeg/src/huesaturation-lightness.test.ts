import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: two complete RGB24 frames per case.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/huesaturation-lightness.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string, string]> };
  reference: { hex: string };
}[];

for (const { case: sample, reference } of cases) {
  it(`matches all recorded frames for ${sample.name}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(sample.files).map(([path, [hex]]) =>
      [`/${path}`, Buffer.from(hex, "hex")])));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += Buffer.from(bytes).toString(); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), reference.hex);
    for (const [path, [hex]] of Object.entries(sample.files)) {
      assert.equal((volume.readFileSync(`/${path}`) as Buffer).toString("hex"), hex);
    }
  });
}
