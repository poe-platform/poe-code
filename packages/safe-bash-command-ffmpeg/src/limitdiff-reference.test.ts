import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four textured YUV444P frames at 8, 16 and 32 pixels
// square, elasticity 1/2/3, and luma/chroma/all-plane masks. Include both signs
// and distances below, within and above the elastic transition band. The third
// stream controls gating; output pixels come only from the first two streams.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/limitdiff-reference.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expected: string }[];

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
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expected);
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}

for (const [graph, message] of [
  ["[0:v][1:v]limitdiff=reference=1[v]", "requires three inputs"],
  ["[0:v][1:v][2:v]limitdiff=reference=0[v]", "requires two inputs"]
]) {
  it(`rejects incompatible input pads for ${graph}`, async () => {
    const fixture = cases[0]!;
    const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [`/${name}`, Buffer.from(hex, "hex")])));
    const args = [...fixture.args];
    args[args.indexOf("-filter_complex") + 1] = graph!;
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(message!), stderr);
    assert.equal(volume.existsSync("/out"), false);
  });
}
