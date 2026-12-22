import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { curves } from "./curves.js";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against a natural cubic model.
const names = ["none", "color_negative", "cross_process", "darker", "increase_contrast", "lighter", "linear_contrast", "medium_contrast", "negative", "strong_contrast", "vintage"];
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/curves-numbers.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string;
}[];

async function run(fixture: typeof cases[number], limits: FfmpegLimits = {}, filter?: string) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  const args = [...fixture.case.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) it(`matches recorded ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});

for (const [preset, name] of names.entries()) it(`matches named preset ${name}`, async () => {
  const fixture = cases[preset]!;
  const output = await run(fixture, {}, `curves=preset=${name}`);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});

it("preserves output when curves input, output, memory or pixel limits are exceeded", async () => {
  const fixture = cases[1]!;
  const length = Buffer.from(fixture.case.files["/in"]!, "hex").length;
  for (const limits of [
    { maxInputBytes: length - 1 }, { maxOutputBytes: length - 1 },
    { maxMemoryBytes: 255 }, { maxPixelsPerFrame: 63 }
  ]) {
    const output = await run(fixture, limits);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes(Object.keys(limits)[0]!) ||
      "maxInputBytes" in limits && output.stderr.includes("EFBIG"), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  }
});

for (const filter of ["curves=preset=unknown", "curves=preset=-1", "curves=preset=11", "curves=preset=1.5", "curves=preset=darker:bogus=1"]) {
  it(`rejects ${filter} without replacing output`, async () => {
    const output = await run(cases[0]!, {}, filter);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes("curves"), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  });
}

it("accounts for all three numeric preset lookup tables and retained output", async () => {
  const data = new Uint8Array(8 * 8 * 4).fill(128);
  const frame = { width: 8, height: 8, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const maxMemoryBytes of [767, 831, 1023]) {
    await assert.rejects(curves([frame], "preset=1", new MediaBudgetTracker({ maxMemoryBytes })),
      { limitName: "maxMemoryBytes" });
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
  await curves([frame], "preset=1", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 1024);
  assert.equal(budget.getStats().currentMemoryBytes, data.byteLength);
  assert.ok(data.every(value => value === 128));
});

it("checks CPU and accepts cancellation during numeric preset pixel work", async () => {
  const data = new Uint8Array(128 * 128 * 4).fill(128);
  const frame = { width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop numeric curves");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (++checks !== 6) return;
      if (cancel) timer = setImmediate(() => controller.abort(reason));
      else throw reason;
    };
    try {
      await assert.rejects(curves([frame], "preset=1", budget, controller.signal), error => error === reason);
      assert.equal(checks, 6);
      assert.ok(data.every(value => value === 128));
    } finally { clearImmediate(timer); }
  }
});
