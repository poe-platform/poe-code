import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createGeq } from "./geq.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete two-frame outputs recorded with FFmpeg 7.0.2.
const cases = JSON.parse(readFileSync(new URL("./fixtures/geq-yuva444p.json", import.meta.url), "utf8")) as {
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

it("preserves planar samples, alpha, timing, and immutable input within its memory budget", async () => {
  const data = new Uint8Array(16);
  const pixels = Uint8Array.from([10, 11, 12, 13, 40, 41, 42, 43, 80, 81, 82, 83, 120, 121, 122, 123]);
  const frame = { width: 2, height: 2, data, ptsSeconds: 1.5, durationSeconds: 0.25, keyframe: false,
    native: { width: 2, height: 2, pixels, rgba: data, format: 79, colorspace: 5, fullRange: 0 } };
  const before = structuredClone(frame);
  const expression = "lum=st(0,p(X,Y)):cb=p(X,Y)+ld(0):cr=p(X,Y)+N:a=p(X,Y)+T*2:i=nearest";
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 112 });
  const output = await createGeq(expression, "yuva444p", budget)(frame, 2);
  assert.deepEqual([...output.native!.pixels], [10, 11, 12, 13, 40, 41, 42, 43, 82, 83, 84, 85, 123, 124, 125, 126]);
  assert.deepEqual([...output.data.filter((_, i) => i % 4 === 3)], [123, 124, 125, 126]);
  assert.deepEqual(frame, before);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.equal(budget.getStats().currentMemoryBytes, 32);
  assert.equal(budget.getStats().peakMemoryBytes, 112);
  await assert.rejects(createGeq(expression, "yuva444p", new MediaBudgetTracker({ maxMemoryBytes: 111 }))(frame, 0), /maxMemoryBytes/);
  const defaults = await createGeq("lum=p(X,Y):i=nearest", "yuva444p", new MediaBudgetTracker())(frame, 0);
  assert.deepEqual([...defaults.native!.pixels], [...pixels.subarray(0, 12), 255, 255, 255, 255]);
  await assert.rejects(createGeq(expression, "yuva444p", new MediaBudgetTracker())({ ...frame, data: data.slice() }, 0), /retained/);
});

it("releases YUVA output on cancellation, CPU exhaustion, and invalid alpha expressions", async () => {
  const width = 4096, height = 2;
  const data = new Uint8Array(width * height * 4);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width, height, pixels: data.slice(), rgba: data, format: 79, colorspace: 5, fullRange: 0 } };
  const expression = "lum=p(X,Y):cb=p(X,Y):cr=p(X,Y):a=p(X,Y)";
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 28) throw new Error("CPU limit"); };
  await assert.rejects(createGeq(expression, "yuva444p", budget)(frame, 0), /CPU limit/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const controller = new AbortController();
  const cancelled = new MediaBudgetTracker();
  const pending = createGeq(expression, "yuva444p", cancelled, controller.signal)(frame, 0);
  controller.abort(new Error("stop geq"));
  await assert.rejects(pending, /stop geq/);
  assert.equal(cancelled.getStats().currentMemoryBytes, 0);
  const invalid = new MediaBudgetTracker();
  await assert.rejects(createGeq("lum=0:cb=0:cr=0:a=unknown(X,Y)", "yuva444p", invalid)(frame, 0), /expression/);
  assert.equal(invalid.getStats().currentMemoryBytes, 0);
});
