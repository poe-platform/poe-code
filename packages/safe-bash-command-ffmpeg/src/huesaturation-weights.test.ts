import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete two-frame RGB24 outputs recorded with FFmpeg 7.0.2.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/huesaturation-weights.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; input: string; expected: string;
}[];

async function render(recording: typeof recordings[number], filter?: string) {
  const volume = Volume.fromJSON({ "/0": Buffer.from(recording.input, "hex"), "/out": "existing output" });
  const args = [...recording.args];
  if (filter !== undefined) args[args.indexOf("-filter_complex") + 1] = `[0:v]${filter}[v]`;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/0"), Buffer.from(recording.input, "hex"));
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const recording of recordings) {
  it(`matches every reference byte for ${recording.name}`, async () => {
    const result = await render(recording);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(recording.expected, "hex"));
  });
}

for (const size of ["8x8", "16x16", "32x32"]) {
  it(`preserves the ${size} null control`, async () => {
    const recording = recordings.find(item => item.args.includes(size))!;
    const result = await render(recording, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(recording.input, "hex"));
  });
}

it("rejects invalid weights without replacing output", async () => {
  for (const option of ["rw=-0.01", "gw=1.01", "bw=NaN", "rw="]) {
    const result = await render(recordings[0]!, `huesaturation=strength=100:saturation=-1:${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /huesaturation/);
    assert.equal(result.output.toString(), "existing output");
  }
});
