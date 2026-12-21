import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/eq-saturation.json" with { type: "json" };

async function run(args: string[], inputHex: string, maxOutputBytes = 1024 * 1024) {
  const files = new Map([["/in", Buffer.from(inputHex, "hex")], ["/out", Buffer.from("KEEP")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg", args: ["-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { ...result, stderr, output: Buffer.from(files.get("/out")!) };
}

// Recorded FFmpeg 7.0.2 output: three YUV444P frames at each size and saturation.
for (const fixture of fixtures) {
  it(`matches every native Y, Cb and Cr byte for ${fixture.name}`, async () => {
    const result = await run(fixture.args, fixture.inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.nativeHex);
  });
}

for (const fixture of fixtures.filter((_, index) => index % 2 === 0)) {
  it(`preserves the same-format null control for ${fixture.name}`, async () => {
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = "null";
    const result = await run(args, fixture.inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.inputHex);
  });
}

it("enforces output limits without replacing the destination", async () => {
  const fixture = fixtures[0]!;
  const result = await run(fixture.args, fixture.inputHex, fixture.nativeHex.length / 2 - 1);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

for (const filter of ["eq", "eq=saturation=1", "eq=1:0:1:1:1:1:1:1:0"]) {
  it(`preserves default equalizer bytes for ${filter}`, async () => {
    const fixture = fixtures[0]!;
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = filter;
    const result = await run(args, fixture.inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.inputHex);
  });
}

for (const filter of ["eq=saturation=NaN", "eq=saturation=", "eq=gamma_r=2", "eq=unknown=1", "eq=eval=invalid"]) {
  it(`rejects unsupported equalizer settings without replacing output: ${filter}`, async () => {
    const fixture = fixtures[0]!;
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = filter;
    const result = await run(args, fixture.inputHex);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("eq"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("supports positional saturation and explicit default gamma in a filter graph", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  const index = args.indexOf("-vf");
  args.splice(index, 2, "-filter_complex", "[0:v]eq=1:0:0.5:gamma=1[out]", "-map", "[out]");
  const result = await run(args, fixture.inputHex);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), fixture.nativeHex);
});

it("retains saturated YUV for the following filter", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] += ",negate=components=y";
  const result = await run(args, fixture.inputHex);
  const expected = Buffer.from(fixture.nativeHex, "hex");
  for (let frame = 0; frame < 3; frame++) {
    for (let pixel = 0; pixel < 48; pixel++) expected[frame * 144 + pixel] = 255 - expected[frame * 144 + pixel]!;
  }
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});

for (const [format, inputHex, expected] of [
  ["yuv420p", "000febff00ff", "000febff3fbe"],
  ["yuv422p", "000febff007f80ff", "000febff3f7e7fbe"]
] as const) {
  it(`saturates both subsampled chroma planes in ${format}`, async () => {
    const result = await run(["-f", "rawvideo", "-pixel_format", format, "-video_size", "2x2",
      "-i", "/in", "-vf", "eq=saturation=0.5", "-pix_fmt", format, "-f", "rawvideo", "/out"], inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), expected);
  });
}

it("refreshes RGB after desaturating retained YUV", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] = "eq=saturation=0,format=rgba";
  args[args.indexOf("-pix_fmt") + 1] = "rgba";
  const saturated = await run(args, fixture.inputHex);
  assert.equal(saturated.exitCode, 0, saturated.stderr);
  assert.equal(saturated.output.length, 3 * 48 * 4);
  for (let offset = 0; offset < saturated.output.length; offset += 4) {
    const channels = saturated.output.subarray(offset, offset + 3);
    // eq's neutral chroma is 127, so RGB is near gray rather than exactly gray.
    assert.ok(Math.max(...channels) - Math.min(...channels) <= 4);
    assert.equal(saturated.output[offset + 3], 255);
  }
});
