import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { audioPermissions } from "./audio-aperms.js";

it("aperms admits its fixed scratch before processing frames", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 511 });
  let writes = 0;
  await assert.rejects(audioPermissions("random:1", 8, budget, {
    logLevel: 40, async write() { writes++; }
  }), /maxMemoryBytes/);
  assert.equal(writes, 0);
});

it("aperms bounds cumulative diagnostic bytes and releases scratch on rejection", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 512, maxOutputBytes: 64 });
  let emitted = 0;
  await assert.rejects(audioPermissions("random:1", 1000, budget, {
    logLevel: 40, async write(text) { emitted += Buffer.byteLength(text); }
  }), /maxOutputBytes/);
  assert.ok(emitted > 0 && emitted <= 64);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("aperms honors cancellation between frames and releases scratch", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 512 });
  const controller = new AbortController();
  let frames = 0;
  await assert.rejects(audioPermissions("random:1234", 1000, budget, {
    logLevel: 40, async write(text) {
      if (text.includes(" -> ") && ++frames === 2) controller.abort(new Error("stop permissions"));
    }
  }, controller.signal), error => error === controller.signal.reason);
  assert.equal(frames, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
