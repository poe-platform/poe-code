import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { excludeColors } from "./noformat-colors.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./noformat-space-cases.json" with { type: "json" };

it("shares eligible frames without scratch allocation and checks cancellation between frames", async () => {
  const frame = { width: 1, height: 1, data: new Uint8Array(4), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const controller = new AbortController();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const frames = excludeColors([frame, frame], [1, 9], [2], "yuv444p", undefined, budget, controller.signal);
  assert.equal((await frames.next()).value, frame);
  const reason = new Error("stop between frames");
  controller.abort(reason);
  await assert.rejects(frames.next(), error => error === reason);
});

// Recorded with FFmpeg 7.0.2, including unchanged planar samples at three sizes.
for (const fixture of cases) {
  it(fixture.name, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([path, hex]) =>
      [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    const errors: Uint8Array[] = [];
    const argumentValues = createCommandArguments(fixture.args);
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: argumentValues.args, argumentValues,
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.hex);
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

for (const [filter, succeeds] of [
  ["noformat=color_spaces=bt709|bt2020_ncl:color_ranges=full:pix_fmts=rgb24", true],
  ["setparams=colorspace=bt470bg:range=tv,noformat=color_spaces=bt709:color_ranges=pc", true],
  ["loop=loop=-1:size=1,noformat=color_spaces=bt709,trim=end_frame=4", true],
  ["noformat=color_spaces=", false],
  ["noformat=color_spaces=bt709|", false],
  ["noformat=color_spaces=bogus", false],
  ["noformat=color_ranges=bogus", false],
  ["noformat=color_spaces=unspecified", false],
  ["setparams=colorspace=bt709,noformat=color_spaces=bt709", false],
  ["setparams=range=pc,noformat=color_ranges=full", false]
] as const) {
  it(`validates ${filter}`, async () => {
    const fixture = cases[0]!;
    const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.files["0"], "hex") });
    const args = [...fixture.args];
    args[args.indexOf("-filter_complex") + 1] = `[0:v]${filter}[v]`;
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode === 0, succeeds, stderr);
    if (!succeeds) {
      assert.ok(stderr.includes("noformat:"), stderr);
      assert.equal(volume.existsSync("/out"), false);
    } else assert.equal(volume.statSync("/out").size, 3072);
  });
}

for (const limits of [{ maxPixelsPerFrame: 255 }, { maxFrames: 3 }, { maxMemoryBytes: 1024 }]) {
  it(`enforces ${JSON.stringify(limits)} with color exclusions`, async () => {
    const fixture = cases[0]!;
    const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.files["0"], "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.existsSync("/out"), false);
  });
}
