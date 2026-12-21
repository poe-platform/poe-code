import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results: two YUV444P frames per input, at three sizes.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/mergeplanes-alpha.json.gz", import.meta.url))).toString()) as
  { args: string[]; files: Record<string, string>; expected: string }[];

for (const fixture of cases) {
  const size = fixture.args[fixture.args.indexOf("-video_size") + 1]!;
  it(`routes color into alpha across independent streams at ${size}: ${fixture.args[fixture.args.indexOf("-filter_complex") + 1]}`, async () => {
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.files)
      .map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")])));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expected);
    for (const [path, hex] of Object.entries(fixture.files)) {
      assert.equal((volume.readFileSync(`/${path}`) as Buffer).toString("hex"), hex);
    }
  });
}
