import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const references = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/zscale-size.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; input: string; expected: string;
}[];

async function resize(reference: typeof references[number], options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(reference.input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", ...reference.args], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), reference.input);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

// Complete raw outputs from two matching FFmpeg 7.0.2 runs, for both input sizes.
for (const reference of references) {
  it(`zscale preserves native YUV444 samples: ${reference.name}`, async () => {
    const { result, stderr, bytes } = await resize(reference);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(reference.expected, "hex");
    assert.equal(bytes.length, expected.length);
    const mismatch = bytes.findIndex((value, index) => value !== expected[index]);
    assert.equal(mismatch, -1, `byte ${mismatch}: ${bytes[mismatch]} vs ${expected[mismatch]}`);
  });
}

for (const limits of [{ maxPixelsPerFrame: 191 }, { maxOutputBytes: 1 }, { maxMemoryBytes: 1 }]) {
  it(`zscale respects ${Object.keys(limits)[0]} and preserves destination`, async () => {
    const { result, stderr, bytes } = await resize(references[1]!, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}

for (const filter of ["zscale=w=1/0:h=8", "zscale=w=0/0:h=8", "zscale=w=-1:h=8",
  "zscale=size=12x8:w=12", "zscale=s=12x", "zscale=w=12:h=8:filter=unknown", "zscale=unknown=1"]) {
  it(`rejects invalid zscale options: ${filter}`, async () => {
    const reference = references[1]!;
    const args = [...reference.args];
    args[args.indexOf("-vf") + 1] = filter;
    const { result, bytes, stderr } = await resize({ ...reference, args });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}
