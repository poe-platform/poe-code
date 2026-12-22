import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2, one graph thread; four frames per case exercise error reset.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/colorspace-dither.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string, string]> };
  reference: { hex: string };
}[];

for (const { case: recording, reference } of recordings) {
  it(`matches recorded ${recording.name}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(recording.files)
      .map(([path, [hex]]) => [`/${path}`, Buffer.from(hex, "hex")])));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: recording.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(reference.hex, "hex");
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first mismatched output byte");
  });
}
