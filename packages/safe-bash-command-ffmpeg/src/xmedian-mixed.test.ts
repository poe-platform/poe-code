import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four 4 fps main frames and four 3 fps secondary frames.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/xmedian-mixed.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputs: string[]; hex: string;
}[];
for (const fixture of cases) {
  it(`matches recorded ${fixture.name}`, async () => {
    const files = Object.fromEntries(fixture.inputs.map((hex, i) => [`/${i}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: fixture.args,
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.hex);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

it("enforces the output limit before writing the merged stream", async () => {
  const fixture = cases[0]!;
  const volume = Volume.fromJSON(Object.fromEntries(fixture.inputs.map((hex, i) => [`/${i}`, Buffer.from(hex, "hex")])));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: fixture.hex.length / 2 - 1 } }), {
    args: fixture.args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.existsSync("/out"), false);
});
