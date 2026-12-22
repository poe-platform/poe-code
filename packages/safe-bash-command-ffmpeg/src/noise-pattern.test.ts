import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 scalar and native outputs agree for three 16×16 frames.
const reference: { inputHex: string; cases: { name: string; args: string[]; hex: string }[] } =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/noise-pattern.json.gz", import.meta.url))).toString());

for (const { name, args, hex } of reference.cases) {
  it(`matches native Gaussian noise ${name}, including unchanged planes and repeated frames`, async () => {
    const input = Buffer.from(reference.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({
      limits: { maxInputBytes: input.length, maxOutputBytes: input.length }
    }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(volume.readFileSync("/out").toString("hex"), hex);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
  it(`enforces ${limit} before publishing pattern output`, async () => {
    const input = Buffer.from(reference.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
    const args = ["-y", ...reference.cases.find(entry => entry.name === "all_flags/p")!.args];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { [limit]: input.length - 1 } }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes(limit) || (limit === "maxInputBytes" && stderr.includes("EFBIG")), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}
