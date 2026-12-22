import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { renderLife } from "./life.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// Compact hashes of FFmpeg 7.0.2 RGB24 recordings, including all four generations.
const fixtures = JSON.parse(readFileSync(new URL("./life-filename-cases.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; files: Record<string, string>; bytes: number; sha256: string;
}[];

for (const fixture of fixtures) {
  it(`life pattern matches FFmpeg 7.0.2: ${fixture.name}`, async () => {
    const files = new Map(Object.entries(fixture.files).map(([path, text]) => [path, new TextEncoder().encode(text)]));
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, errors);
    const output = files.get("/out")!;
    assert.equal(output.length, fixture.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
  });
}

for (const [pattern, lit] of [
  ["! \t~\r\n\nX\n", [37, 40, 69]],
  ["XXX\nignored", [54, 55, 56]],
  ["", []]
] as const) {
  it(`life centers complete rows and printable ASCII cells: ${JSON.stringify(pattern)}`, () => {
    const steps = renderLife(16, 8, 1, 4, {}, new MediaBudgetTracker(), new TextEncoder().encode(pattern));
    let step = steps.next();
    while (!step.done) step = steps.next();
    assert.deepEqual([...step.value[0]!.data.entries()]
      .filter(([index, value]) => index % 4 === 0 && value === 255).map(([index]) => index / 4), lit);
  });
}

for (const pattern of ["X".repeat(17) + "\n", "X\n".repeat(9)]) {
  it("life rejects a pattern larger than the frame", () => {
    const steps = renderLife(16, 8, 1, 4, {}, new MediaBudgetTracker(), new TextEncoder().encode(pattern));
    assert.throws(() => { while (!steps.next().done) { /* consume batches */ } }, /cannot contain/);
  });
}

for (const limits of [
  { maxMemoryBytes: 255 }, // Two grids do not fit.
  { maxMemoryBytes: 767 }, // The first RGBA frame does not fit with both grids.
  { maxMemoryBytes: 1279 }, // The second retained frame does not fit.
  { maxPixelsPerFrame: 127 },
  { maxFrames: 1 }
]) {
  it(`life pattern retains resource limits ${JSON.stringify(limits)}`, () => {
    const steps = renderLife(16, 8, 4, 4, {}, new MediaBudgetTracker(limits), new TextEncoder().encode("XXX\n"));
    assert.throws(() => { while (!steps.next().done) { /* consume batches */ } },
      new RegExp(Object.keys(limits)[0]!));
  });
}

it("life pattern checks CPU while scanning, filling, rendering and evolving", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const pattern = new TextEncoder().encode(("X".repeat(63) + "\n").repeat(32));
  for (const batches of [1, 3, 5, 7]) {
    now = 0;
    const steps = renderLife(64, 32, 4, 4, {}, new MediaBudgetTracker({ maxCpuMs: 1 }), pattern);
    for (let i = 0; i < batches; i++) assert.equal(steps.next().done, false);
    now = 2;
    assert.throws(() => steps.next(), /maxCpuMs/);
  }
});

for (const failure of ["missing file", "maxInputBytes", "cancellation"] as const) {
  it(`life pattern ${failure} preserves existing output`, async () => {
    const files = new Map([["/out", new TextEncoder().encode("keep")]]);
    if (failure !== "missing file") files.set("/patterns/grid.txt", new TextEncoder().encode("XXX\n"));
    const controller = new AbortController();
    const reason = new Error("cancel life pattern");
    let checkpoints = 0;
    if (failure === "cancellation") registerYieldCheckpoint(controller.signal, () => {
      if (++checkpoints === 8) controller.abort(reason);
    });
    let errors = "";
    let result: { exitCode: number } | undefined;
    try {
      result = await executeWithFiles(createFfmpegCommand({ limits: failure === "maxInputBytes" ? { maxInputBytes: 3 } : {} }), {
        command: "ffmpeg", args: ["-y", "-f", "lavfi", "-i", "life=s=64x32:r=4:f=patterns/grid.txt", "-frames:v", "4", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
      }, files);
    } catch (error) {
      assert.equal(failure, "cancellation");
      assert.equal(error, reason);
    }
    if (result) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(errors.includes(failure === "cancellation" ? reason.message : failure === "maxInputBytes" ? "EFBIG" : "grid.txt"), errors);
    }
    if (failure === "cancellation") assert.equal(checkpoints, 8);
    assert.equal(new TextDecoder().decode(files.get("/out")), "keep");
  });
}
