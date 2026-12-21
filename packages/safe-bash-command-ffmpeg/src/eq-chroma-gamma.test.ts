import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createEq } from "./eq.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/eq-chroma-gamma.json" with { type: "json" };

async function run(fixture: typeof fixtures[number], filter?: string, complex = false) {
  const args = [...fixture.args];
  const index = args.indexOf("-vf");
  if (filter) args[index + 1] = filter;
  if (complex) args.splice(index, 2, "-filter_complex", `[0:v]${args[index + 1]}[out]`, "-map", "[out]");
  const files = new Map([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  return Buffer.from(files.get("/out")!).toString("hex");
}

// Recorded FFmpeg 7.0.2 output: three YUV444P frames per option set and size.
for (const fixture of fixtures) {
  it(`matches native YUV gamma tables: ${fixture.name}`, async () => {
    assert.equal(await run(fixture), fixture.nativeHex);
  });
}

it("supports positional channel gamma controls in a complex graph", async () => {
  assert.equal(await run(fixtures[0]!, "eq=1:0:0.5:1.5:4:2:0.5:0.5:0", true), fixtures[0]!.nativeHex);
});

for (const filter of ["null", "eq=gamma=0.5:gamma_r=2:gamma_g=2:gamma_b=2"]) {
  it(`preserves every input byte for ${filter}`, async () => {
    assert.equal(await run(fixtures[0]!, filter), fixtures[0]!.inputHex);
  });
}

for (const [format, chromaSize] of [["yuv420p", 4], ["yuv422p", 6]] as const) {
  it(`applies separate gamma tables to odd-sized ${format} chroma planes`, async () => {
    const fixture = { name: format, inputHex: "36".repeat(9 + 2 * chromaSize), nativeHex: "",
      args: ["-f", "rawvideo", "-pixel_format", format, "-video_size", "3x3", "-i", "/in",
        "-vf", fixtures[0]!.args[fixtures[0]!.args.indexOf("-vf") + 1]!, "-pix_fmt", format, "-f", "rawvideo", "/out"] };
    // The recorded 444P fixture maps sample 54 to Y=103, Cb=61, Cr=107.
    assert.equal(await run(fixture), "67".repeat(9) + "3d".repeat(chromaSize) + "6b".repeat(chromaSize));
  });
}

function frame(width = 2, height = 2) {
  const pixels = new Uint8Array(width * height * 3).fill(54);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

const options = "gamma=1.5:gamma_g=2:gamma_b=0.5:gamma_r=4:gamma_weight=0.5:saturation=0.5";
it("admits all three lookup tables and output storage before allocation", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 768 + 28 });
  const result = await createEq(options, budget)(input);
  assert.deepEqual([...result.native!.pixels], [103, 103, 103, 103, 61, 61, 61, 61, 107, 107, 107, 107]);
  assert.ok(input.native.pixels.every(value => value === 54));
  assert.equal(result.ptsSeconds, input.ptsSeconds);
  assert.equal(result.durationSeconds, input.durationSeconds);
  assert.equal(budget.getStats().peakMemoryBytes, 768 + 28);
  assert.throws(() => createEq(options, new MediaBudgetTracker({ maxMemoryBytes: 767 })), /maxMemoryBytes/);
  await assert.rejects(async () => createEq(options, new MediaBudgetTracker({ maxMemoryBytes: 795 }))(input), /maxMemoryBytes/);
});

it("checks CPU and cancellation while applying channel gamma within a frame", async () => {
  const input = frame(256, 256);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop chroma gamma correction");
    const filter = createEq(options, budget, controller.signal);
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
