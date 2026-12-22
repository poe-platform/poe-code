import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { renderLife } from "./life.js";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, checked independently against seeded wrapped B3/S23.
const fixtures = JSON.parse(readFileSync(new URL("./life-cases.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; limits: Record<string, number> };
  sha256: string;
  lit: number[];
}[];

for (const fixture of fixtures) {
  it(`life matches FFmpeg 7.0.2: ${fixture.case.name}`, async () => {
    const files = new Map<string, Uint8Array>();
    const errors: string[] = [];
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.case.limits }), {
      command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(new TextDecoder().decode(bytes)); } }
    }, files);
    assert.equal(result.exitCode, 0, errors.join(""));
    const output = files.get("/out")!;
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    const frameBytes = output.length / 4;
    assert.deepEqual(fixture.lit.map((_, i) => output.subarray(i * frameBytes, (i + 1) * frameBytes)
      .filter((value, index) => index % 3 === 0 && value === 255).length), fixture.lit);
  });
}

for (const mold of ["0", "64"]) for (const limits of [
  { maxMemoryBytes: 543 }, // Two grids and the RNG do not fit.
  { maxMemoryBytes: 1055 }, // First retained RGBA frame does not fit.
  { maxMemoryBytes: 1567 }, // Second retained frame does not fit.
  { maxPixelsPerFrame: 127 },
  { maxFrames: 1 }
]) {
  it(`life mold=${mold} retains resource limits ${JSON.stringify(limits)}`, () => {
    const steps = renderLife(16, 8, 4, 4, { seed: "42", ratio: "0.5", rule: "B36/S23", mold, mold_color: "red" }, new MediaBudgetTracker(limits));
    assert.throws(() => { while (!steps.next().done) { /* consume pixel batches */ } },
      new RegExp(Object.keys(limits)[0]!));
  });
}

it("life checks CPU during initialization, rendering and evolution", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const batches of [1, 3, 5]) {
    now = 0;
    const steps = renderLife(64, 32, 4, 4, { seed: "42", rule: "B36/S23", mold: "64", mold_color: "red" }, new MediaBudgetTracker({ maxCpuMs: 1 }));
    for (let i = 0; i < batches; i++) assert.equal(steps.next().done, false);
    now = 2;
    assert.throws(() => steps.next(), /maxCpuMs/);
  }
});

it("life cancels cooperatively without replacing the output", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel life generation");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++checkpoints === 8) controller.abort(reason);
  });
  const files = new Map([["/out", new TextEncoder().encode("keep")]]);
  let errors = "";
  try {
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-y", "-f", "lavfi", "-i", "life=s=64x32:r=4:seed=42:rule=B36/S23:mold=64:mold_color=red", "-frames:v", "4", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(errors.includes(reason.message), errors);
  } catch (error) { assert.equal(error, reason); }
  assert.equal(checkpoints, 8);
  assert.equal(new TextDecoder().decode(files.get("/out")), "keep");
});
