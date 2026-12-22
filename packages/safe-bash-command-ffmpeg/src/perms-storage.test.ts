import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { applyFramePermissions } from "./perms.js";

function frame(): MediaVideoFrame {
  const data = new Uint8Array([1, 2, 3, 255]);
  return { width: 1, height: 1, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width: 1, height: 1, rgba: data, pixels: new Uint8Array([1, 2, 3]), format: 5, colorspace: 2, fullRange: 0 } };
}
const quiet = { logLevel: 0, async write() {} };
it("preserves read-only storage and copies it before restoring writability", async () => {
  const source = frame();
  const budget = new MediaBudgetTracker();
  const readonly = await applyFramePermissions([source], "ro", budget, quiet);
  assert.equal(readonly[0], source);
  const writable = (await applyFramePermissions(readonly, "rw", budget, quiet))[0]!;
  assert.notEqual(writable.data, source.data);
  assert.notEqual(writable.native!.pixels, source.native!.pixels);
  assert.equal(writable.native!.rgba, writable.data);
  assert.deepEqual(writable, source);
  writable.data[0] = 99;
  writable.native!.pixels[0] = 99;
  assert.equal(source.data[0], 1);
  assert.equal(source.native!.pixels[0], 1);
  assert.equal((await applyFramePermissions([writable], "rw", budget, quiet))[0], writable);
});
it("rejects storage and copy budgets before allocation and preserves input", async () => {
  const source = frame();
  await assert.rejects(applyFramePermissions([source], "random:42", new MediaBudgetTracker({ maxMemoryBytes: 0 }), quiet), /maxMemoryBytes/);
  await applyFramePermissions([source], "ro", new MediaBudgetTracker(), quiet);
  await assert.rejects(applyFramePermissions([source], "rw", new MediaBudgetTracker({ maxMemoryBytes: 300 }), quiet), /maxMemoryBytes/);
  await assert.rejects(applyFramePermissions([source], "rw", new MediaBudgetTracker({ maxFrames: 0 }), quiet), /maxFrames/);
  assert.equal(source.data[0], 1);
});
it("propagates cancellation without changing frame storage", async () => {
  const source = frame();
  const reason = new Error("stop permissions");
  await assert.rejects(applyFramePermissions([source], "random:42", new MediaBudgetTracker(), quiet, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(source.data[0], 1);
});
for (const option of ["mode=unknown", "mode=5", "seed=-2", "seed=4294967296", "seed=NaN", "bogus=1"]) {
  it(`rejects ${option}`, async () => {
    await assert.rejects(applyFramePermissions([frame()], option, new MediaBudgetTracker(), quiet), /perms/);
  });
}
