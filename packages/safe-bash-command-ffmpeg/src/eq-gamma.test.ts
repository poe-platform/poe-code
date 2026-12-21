import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createEq } from "./eq.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/eq-gamma.json" with { type: "json" };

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

// Recorded FFmpeg 7.0.2 output: three YUV444P frames per size and gamma weight.
for (const fixture of fixtures) {
  it(`matches native luma gamma and unchanged chroma for ${fixture.name}`, async () => {
    const result = await run(fixture.args, fixture.inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.nativeHex);
  });
}

for (const filter of ["null", "eq=gamma=1:gamma_weight=0.5", "eq=gamma=1.5:gamma_weight=0"]) {
  it(`preserves every input byte for ${filter}`, async () => {
    const fixture = fixtures[0]!;
    const args = [...fixture.args];
    args[args.indexOf("-vf") + 1] = filter;
    const result = await run(args, fixture.inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.inputHex);
  });
}

for (const [format, inputHex] of [["yuv420p", "00367dff00ff"], ["yuv422p", "00367dff007f80ff"]] as const) {
  it(`corrects luma endpoints and preserves subsampled chroma in ${format}`, async () => {
    const result = await run(["-f", "rawvideo", "-pixel_format", format, "-video_size", "2x2", "-i", "/in",
      "-vf", "eq=gamma=1.5:gamma_weight=0.5", "-pix_fmt", format, "-f", "rawvideo", "/out"], inputHex);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), "00488eff" + inputHex.slice(8));
  });
}

it("combines gamma and saturation without changing either correction", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  args[args.indexOf("-vf") + 1] += ":saturation=0.5";
  const result = await run(args, fixture.inputHex);
  args[args.indexOf("-vf") + 1] = "eq=saturation=0.5";
  const expected = await run(args, fixture.nativeHex);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.deepEqual(result.output, expected.output);
});

it("supports positional gamma and weight in a complex filter graph", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  args.splice(args.indexOf("-vf"), 2, "-filter_complex", "[0:v]eq=1:0:1:1.5:1:1:1:0.5:0[out]", "-map", "[out]");
  const result = await run(args, fixture.inputHex);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), fixture.nativeHex);
});

it("enforces output limits without replacing the destination", async () => {
  const fixture = fixtures[0]!;
  const result = await run(fixture.args, fixture.inputHex, fixture.nativeHex.length / 2 - 1);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

it("refreshes RGB from the gamma-corrected full-range native pixels", async () => {
  const fixture = fixtures[0]!;
  const args = [...fixture.args];
  args[args.indexOf("-pixel_format") + 1] = "yuvj444p";
  args[args.indexOf("-pix_fmt") + 1] = "rgba";
  const result = await run(args, fixture.inputHex);
  args[args.indexOf("-vf") + 1] = "null";
  const expected = await run(args, fixture.nativeHex);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.deepEqual(result.output, expected.output);
});

function frame(width = 256, height = 256) {
  const pixels = new Uint8Array(width * height * 3).fill(54);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("admits the lookup and frame storage without mutating the input or timing", async () => {
  const input = frame(2, 2);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 + 28 });
  const result = await createEq("gamma=1.5:gamma_weight=0.5", budget)(input);
  assert.deepEqual([...result.native!.pixels], [72, 72, 72, 72, 54, 54, 54, 54, 54, 54, 54, 54]);
  assert.ok(input.native.pixels.every(value => value === 54));
  assert.equal(result.ptsSeconds, input.ptsSeconds);
  assert.equal(result.durationSeconds, input.durationSeconds);
  assert.equal(budget.getStats().peakMemoryBytes, 256 + 28);
  assert.throws(() => createEq("gamma=1.5", new MediaBudgetTracker({ maxMemoryBytes: 255 })), /maxMemoryBytes/);
  await assert.rejects(async () => createEq("gamma=1.5", new MediaBudgetTracker({ maxMemoryBytes: 283 }))(input), /maxMemoryBytes/);
});

it("checks CPU and cancellation while applying gamma within a frame", async () => {
  const input = frame();
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop gamma correction");
    const filter = createEq("gamma=1.5", budget, controller.signal);
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== 3) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(filter(input), error => error === reason);
    assert.ok(input.native.pixels.every(value => value === 54));
  }
});
