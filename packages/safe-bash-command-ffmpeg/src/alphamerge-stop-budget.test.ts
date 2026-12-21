import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { alphamerge, parseAlphamergeGraph } from "./alphamerge.js";

for (const option of ["shortest=1", "eof_action=endall", "eof_action=pass:shortest=1"]) {
  it(`stops at the final matte timestamp and only reserves emitted frames with ${option}`, async () => {
    const frames = Array.from({ length: 6 }, (_, index) => ({ width: 2, height: 2,
      data: new Uint8Array(16).fill(index + 1), ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true }));
    const mattes = [frames[0]!, { ...frames[2]! }];
    const graph = parseAlphamergeGraph(`alphamerge=${option}`, [])!;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 48 });
    const output = await alphamerge(frames, mattes, graph.repeatLast, budget, undefined, graph.shortest);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5]);
    assert.deepEqual(output.map(frame => frame.data[3]), [1, 1, 3]);
    assert.equal(budget.getStats().currentMemoryBytes, 48);
    for (const [index, frame] of frames.entries()) assert.ok(frame.data.every(value => value === index + 1));
  });
}

it("yields to scheduled cancellation while copying a retained alphamerge frame", async () => {
  const input = { width: 128, height: 128, data: new Uint8Array(65536).fill(128),
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop alphamerge");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(alphamerge([input], [input], true, budget, controller.signal, true), error => error === reason);
  } finally { clearImmediate(timer); }
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  assert.ok(input.data.every(value => value === 128));
});
