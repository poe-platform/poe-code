import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/selectivecolor-psfile.json" with { type: "json" };

// Complete three-frame FFmpeg 7.0.2 recordings, compressed without changing bytes.
const inputs = fixture.inputs.map(input => inflateSync(Buffer.from(input, "base64")));

async function render(reference = fixture.cases[0]!, settings = Buffer.from(reference.settings, "hex"), filter = "selectivecolor=psfile=/cfg.asv", options: FfmpegCommandsOptions = {}) {
  const input = inputs[reference.input]!;
  const volume = Volume.fromJSON({ "/in": input, "/out": "existing output", "/cfg.asv": settings });
  const args = [...reference.args];
  args[args.indexOf("-vf") + 1] = filter;
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  assert.deepEqual(volume.readFileSync("/cfg.asv"), settings);
  return { ...result, error: Buffer.concat(errors).toString(), output: volume.readFileSync("/out") };
}

for (const reference of fixture.cases) {
  it(`loads ASV settings for ${reference.name}`, async () => {
    const result = await render(reference);
    assert.equal(result.exitCode, 0, result.error);
    assert.deepEqual(result.output, inflateSync(Buffer.from(reference.expected, "base64")));
  });
}

for (const reference of fixture.cases.filter((_, index) => index % 6 === 0)) {
  it(`preserves the null control for ${reference.name}`, async () => {
    const result = await render(reference, undefined, "null");
    assert.equal(result.exitCode, 0, result.error);
    assert.deepEqual(result.output, inputs[reference.input]);
  });
}

for (const [name, offset, value] of [["version", 0, 2], ["method", 2, 2], ["positive percentage", 12, 101], ["negative percentage", 14, -101]] as const) {
  it(`rejects an invalid ASV ${name} without replacing output`, async () => {
    const settings = Buffer.from(fixture.cases[0]!.settings, "hex");
    settings.writeInt16BE(value, offset);
    const result = await render(undefined, settings);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.error, /selectivecolor/);
    assert.equal(result.output.toString(), "existing output");
  });
}

for (const length of [0, 2, 4, 12, 83]) {
  it(`rejects an ASV file truncated to ${length} bytes`, async () => {
    const result = await render(undefined, Buffer.from(fixture.cases[0]!.settings, "hex").subarray(0, length));
    assert.notEqual(result.exitCode, 0);
    assert.match(result.error, /selectivecolor/);
    assert.equal(result.output.toString(), "existing output");
  });
}

it("uses file settings after inline adjustments and resolves relative virtual paths", async () => {
  const result = await render(undefined, undefined, "selectivecolor=correction_method=relative:reds=-1:psfile=cfg.asv");
  assert.equal(result.exitCode, 0, result.error);
  assert.deepEqual(result.output, inflateSync(Buffer.from(fixture.cases[0]!.expected, "base64")));
});

it("does not replace output when the settings file is missing", async () => {
  const result = await render(undefined, undefined, "selectivecolor=psfile=/missing.asv");
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.output.toString(), "existing output");
});

for (const limits of [{ maxInputBytes: inputs[0]!.length + 83 }, { maxMemoryBytes: 32 * 1024 }]) {
  it(`bounds auxiliary file storage with ${Object.keys(limits)[0]}`, async () => {
    const settings = Buffer.alloc(64 * 1024);
    Buffer.from(fixture.cases[0]!.settings, "hex").copy(settings);
    const result = await render(undefined, settings, undefined, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.error, /limit|EFBIG/i);
    assert.equal(result.output.toString(), "existing output");
  });
}
