import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createGeq } from "./geq.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete two-frame outputs recorded with FFmpeg 7.0.2.
const cases = JSON.parse(readFileSync(new URL("./fixtures/geq-gbrap.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; input: string; expected: string;
}[];
for (const fixture of cases) {
  it(`matches recorded ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.expected, "hex"));
  });
}

it("keeps plane expressions and registers independent without mutating the input", async () => {
  const frame = { width: 2, height: 2, data: Uint8Array.from([
    80, 10, 40, 120, 81, 11, 41, 121, 82, 12, 42, 122, 83, 13, 43, 123
  ]), ptsSeconds: 1.5, durationSeconds: 0.25, keyframe: false };
  const before = structuredClone(frame);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 96 });
  const output = await createGeq("g=st(0,p(X,Y)):b=p(X,Y)+ld(0):r=p(X,Y)+N:a=p(X,Y)+T*2:i=nearest", "gbrap", budget)(frame, 2);
  assert.deepEqual([...output.data], [82, 10, 40, 123, 83, 11, 41, 124, 84, 12, 42, 125, 85, 13, 43, 126]);
  assert.deepEqual(frame, before);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
  assert.equal(budget.getStats().peakMemoryBytes, 96);
  await assert.rejects(createGeq("g=0:b=0:r=0:a=0", "gbrap", new MediaBudgetTracker({ maxMemoryBytes: 95 }))(frame, 0), /maxMemoryBytes/);
});

it("releases GBRAP output on cancellation, CPU exhaustion, and invalid expressions", async () => {
  const frame = { width: 4096, height: 2, data: new Uint8Array(4096 * 2 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const expression = "g=p(X,Y):b=p(X,Y):r=p(X,Y):a=p(X,Y)";
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
  await assert.rejects(createGeq(expression, "gbrap", budget)(frame, 0), /CPU limit/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const controller = new AbortController();
  const cancelled = new MediaBudgetTracker();
  const pending = createGeq(expression, "gbrap", cancelled, controller.signal)(frame, 0);
  controller.abort(new Error("stop geq"));
  await assert.rejects(pending, /stop geq/);
  assert.equal(cancelled.getStats().currentMemoryBytes, 0);
  const invalid = new MediaBudgetTracker();
  await assert.rejects(createGeq("g=0:b=0:r=0:a=unknown(X,Y)", "gbrap", invalid)(frame, 0), /expression/);
  assert.equal(invalid.getStats().currentMemoryBytes, 0);
  assert.throws(() => createGeq(`${expression}:i=invalid`, "gbrap", new MediaBudgetTracker()), /interpolation/);
});
