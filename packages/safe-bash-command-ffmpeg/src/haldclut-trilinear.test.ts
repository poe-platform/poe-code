import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { haldclut } from "./haldclut.js";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: off-grid RGB at two sizes, alternating swap/inversion CLUTs.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/haldclut-trilinear.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; inputHex: string; secondHex: string };
  expectedHex: string;
}[];

async function run(fixture = recordings[0]!, limits?: FfmpegCommandsOptions["limits"]) {
  const volume = Volume.fromJSON({
    "/in": Buffer.from(fixture.case.inputHex, "hex"),
    "/in2": Buffer.from(fixture.case.secondHex, "hex"), "/out": "KEEP"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-y", ...fixture.case.args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const fixture of recordings) {
  it(`matches recorded off-grid Hald pixels: ${fixture.case.name}`, async () => {
    const { result, stderr, volume } = await run(fixture);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), fixture.expectedHex);
    assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), fixture.case.inputHex);
    assert.equal((volume.readFileSync("/in2") as Buffer).toString("hex"), fixture.case.secondHex);
  });
}

it("bounds trilinear Hald frames, pixels, memory and output before replacing output", async () => {
  for (const limits of [{ maxFrames: 8 }, { maxPixelsPerFrame: 63 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 767 }]) {
    const { result, stderr, volume } = await run(recordings[0], limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});

function frame(width = 8, height = 8): MediaVideoFrame {
  return { width, height, data: new Uint8Array(width * height * 4), ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
}

it("weights all eight Hald corners using the numeric trilinear alias", async () => {
  const input = frame(1, 1);
  input.data.set([17, 34, 51, 19]); // Fractions 0.2, 0.4, 0.6 within the first cube cell.
  const expected = [48, 12, 32, 8, 73, 18, 48, 12];
  for (let corner = 0; corner < 8; corner++) {
    const clut = frame();
    const node = (corner & 1) + 4 * ((corner >> 1 & 1) + 4 * (corner >> 2));
    clut.data.fill(255, node * 4, node * 4 + 3);
    const [output] = await haldclut([input], [clut], "1", new MediaBudgetTracker());
    assert.deepEqual(output!.data, new Uint8Array([expected[corner]!, expected[corner]!, expected[corner]!, 19]));
  }
});

it("preserves endpoints, alpha and timing and discards stale native Hald pixels", async () => {
  const input = frame(2, 1), clut = frame();
  input.data.set([0, 0, 0, 19, 255, 255, 255, 23]);
  clut.data.set([255, 85, 0, 0]);
  clut.data.set([0, 170, 255, 0], 63 * 4);
  const native = { pixels: input.data, rgba: input.data, width: 2, height: 1, format: 26, colorspace: 2, fullRange: 1 };
  const original = input.data.slice();
  const [output] = await haldclut([{ ...input, native }], [clut], "interp=trilinear", new MediaBudgetTracker());
  assert.deepEqual(output!.data, new Uint8Array([255, 85, 0, 19, 0, 170, 255, 23]));
  assert.equal(output!.native, undefined);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.keyframe, input.keyframe);
  assert.deepEqual(input.data, original);
});

it("admits trilinear output storage and preserves caller reservations on failure", async () => {
  const input = frame(), caller = 17, outputBytes = input.data.length + 136;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + outputBytes * 2 });
  budget.allocateMemory(caller);
  await haldclut([input, input], [frame()], "interp=trilinear", budget);
  assert.equal(budget.getStats().currentMemoryBytes, caller + outputBytes * 2);
  for (const limits of [{ maxMemoryBytes: caller + outputBytes - 1 }, { maxMemoryBytes: caller + outputBytes * 2 - 1 },
    { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(haldclut([input, input], [frame()], "interp=trilinear", limited), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("meters trilinear Hald work incrementally", async () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  await haldclut([frame(32, 24)], [frame()], "interp=trilinear", budget);
  assert.ok(checks >= 32 * 24);
});

for (const cancel of [false, true]) {
  it(`releases trilinear Hald outputs after ${cancel ? "cancellation" : "CPU exhaustion"} inside the second frame`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop Hald interpolation");
    const input = frame(128, 128);
    let checks = 0;
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes <= input.data.length + 136 || ++checks !== 3) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(haldclut([input, input], [frame()], "interp=trilinear", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(checks, 3);
  });
}
