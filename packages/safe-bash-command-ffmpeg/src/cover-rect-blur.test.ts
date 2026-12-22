import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: corner/interior rectangles at three sizes and the numeric alias.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/cover-rect-blur.json.gz", import.meta.url))).toString()) as
  { case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string; stats: string }[];

for (const fixture of fixtures) {
  it(`blends boundary samples without changing other samples: ${fixture.case.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expectedHex);
    if (fixture.case.args.some(arg => arg.includes("metadata=print") || arg.includes("metadata=mode=print"))) {
      assert.equal(volume.readFileSync("/stats", "utf8"), fixture.stats);
    }
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}
