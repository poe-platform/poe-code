import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/alphamerge-eof.json.gz", import.meta.url))).toString()) as
  { name: string; args: string[]; files: Record<string, string>; expectedHex: string }[];

// Recorded FFmpeg 7.0.2 output for four primary frames and two matte frames.
for (const fixture of fixtures) {
  it(`matches recorded ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/out": "keep" });
    for (const [path, hex] of Object.entries(fixture.files)) volume.writeFileSync(`/${path}`, Buffer.from(hex, "hex"));
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-y", ...fixture.args], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expectedHex, "hex"));
  });
}

for (const option of ["eof_action=0", "eof_action=2", "repeatlast=false", "eof_action=pass:repeatlast=1", "repeatlast=0:eof_action=repeat"]) {
  it(`preserves EOF behavior for ${option}`, async () => {
    const fixture = fixtures[option === "eof_action=0" ? 0 : 1]!;
    const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args.map(arg => arg.startsWith("[0:v]") ? `[0:v][1:v]alphamerge=${option}[v]` : arg),
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expectedHex, "hex"));
  });
}
