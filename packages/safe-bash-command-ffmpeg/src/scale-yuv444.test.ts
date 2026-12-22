import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-yuv444.json" with { type: "json" };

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

// Complete two-frame FFmpeg 7.0.2 recordings: default x86 for same-format
// bilinear scaling, -cpuflags 0 for YUV420P/YUV422P conversion.
for (const reference of references) {
  it(`scales native YUV444 ${reference.name}`, async () => {
    const { result, stderr, bytes } = await resize(reference);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(reference.expected, "hex");
    assert.equal(bytes.length, expected.length);
    const mismatch = bytes.findIndex((value, index) => value !== expected[index]);
    assert.equal(mismatch, -1, `byte ${mismatch}: ${bytes[mismatch]} vs ${expected[mismatch]}`);
  });
}

for (const limits of [{ maxPixelsPerFrame: 255 }, { maxOutputBytes: 767 }, { maxMemoryBytes: 1 }]) {
  it(`native YUV resize respects ${Object.keys(limits)[0]} and preserves destination`, async () => {
    const reference = references.find(reference => reference.name === "1/yuv420p/checker/up-area")!;
    const { result, bytes, stderr } = await resize(reference, { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}

for (const format of ["yuv420p", "yuv422p", "yuv444p"]) {
  it(`negotiates ${format} through an explicit format filter`, async () => {
    const reference = references.find(reference => reference.name === (format === "yuv444p" ? "yuv444p/8/bilinear" : `1/${format}/checker/up-lanczos`))!;
    const args = [...reference.args];
    const index = args.indexOf("-vf") + 1;
    args[index] += `,format=pix_fmts=${format}`;
    args.splice(args.indexOf("-pix_fmt"), 2);
    const { result, bytes, stderr } = await resize({ ...reference, args });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(bytes.toString("hex"), reference.expected);
  });
}

it("keeps unchanged geometry on the existing format conversion path", async () => {
  const reference = references[0]!;
  const args = [...reference.args];
  const index = args.indexOf("-vf") + 1;
  args[index] = "null";
  const control = await resize({ ...reference, args });
  assert.equal(control.result.exitCode, 0, control.stderr);
  for (const algorithm of ["area", "bilinear", "lanczos"]) {
    args[index] = `scale=iw:ih:flags=${algorithm}`;
    const scaled = await resize({ ...reference, args });
    assert.equal(scaled.result.exitCode, 0, scaled.stderr);
    assert.deepEqual(scaled.bytes, control.bytes);
  }
});

for (const limits of [{ maxPixelsPerFrame: 143 }, { maxOutputBytes: 863 },
  { maxMemoryBytes: 1 }, { maxFrames: 1 }, { maxSamplesPerTrack: 1 }]) {
  it(`same-format bilinear scaling bounds ${Object.keys(limits)[0]} before publishing`, async () => {
    const reference = references.find(reference => reference.name === "yuv444p/8/bilinear")!;
    const { result, bytes, stderr } = await resize(reference, { limits });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}
