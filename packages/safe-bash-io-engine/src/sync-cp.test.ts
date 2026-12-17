import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { evalSyncCp } from "./internal.js";

for (const option of ["-p", "--preserve", "-vp", "-pv", "--preserve=mode"]) {
  test(`synchronous cp defers ${option} before accessing files`, () => {
    const stat = mock.fn((path: string) => path === "source" ? "file" : "missing");
    const read = mock.fn(() => new Uint8Array([1, 2, 3]));
    const write = mock.fn(() => true);
    const mode = mock.fn(() => 0o6754);
    // undefined delegates to the executor that can preserve mode, owners and times.
    assert.equal(evalSyncCp([option, "source", "target"], stat, read, write, mode), undefined);
    for (const callback of [stat, read, write, mode]) assert.equal(callback.mock.callCount(), 0);
  });
}

test("synchronous cp copies bytes with umask and reports verbose output", () => {
  const bytes = new Uint8Array([0, 255, 10]);
  const writes: unknown[][] = [];
  const result = evalSyncCp(["-v", "source", "target"],
    path => path === "source" ? "file" : "missing",
    () => bytes,
    (...args) => { writes.push(args); return true; },
    () => 0o6754, 0o027);
  assert.equal(result, "'source' -> 'target'\n");
  assert.deepEqual(writes, [["target", bytes, false, 0o750]]);
});

test("synchronous cp treats -p after -- as a filename", () => {
  const bytes = new Uint8Array([1]);
  const writes: unknown[][] = [];
  assert.equal(evalSyncCp(["--", "-p", "target"],
    path => path === "-p" ? "file" : "missing",
    () => bytes,
    (...args) => { writes.push(args); return true; }), "");
  assert.deepEqual(writes, [["target", bytes, false, 0o644]]);
});
