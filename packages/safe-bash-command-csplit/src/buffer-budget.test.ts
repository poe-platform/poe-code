import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings } from "./internal.js";

for (const count of [8, 16, 32]) test(`buffer reservations take linear work for ${count} owners`, t => {
  const controller = new AbortController();
  const context: CommandContext = {
    command: "csplit", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const budget = new Budget(context, settings({ limits: { maxWork: 1, maxBufferedBytes: count * 4 } }));
  const buffers = Reflect.get(budget, "buffers") as Map<object, number>;
  let visits = 0;
  const iterator = buffers[Symbol.iterator].bind(buffers);
  t.mock.method(buffers, Symbol.iterator, function* () {
    for (const entry of iterator()) { visits++; yield entry; }
  });
  const get = t.mock.method(buffers, "get");
  const set = t.mock.method(buffers, "set");
  const remove = t.mock.method(buffers, "delete");
  const owners = Array.from({ length: count }, () => ({}));
  let updates = 0;
  const reserve = (owner: object, bytes: number) => { updates++; budget.reserveBuffered(owner, bytes); };

  for (const owner of owners) reserve(owner, 2);
  for (const owner of owners) reserve(owner, 4);
  const rejected = {};
  assert.throws(() => reserve(rejected, 1), /buffered bytes limit exceeded/);
  assert.equal(buffers.has(rejected), false);
  for (const owner of owners) {
    assert.throws(() => reserve(owner, 5), /buffered bytes limit exceeded/);
    assert.equal(buffers.get(owner), 4);
  }
  for (const owner of owners) reserve(owner, 2);
  const spare = {};
  reserve(spare, count * 2); // Shrinking releases exactly the old reservation delta.
  assert.throws(() => reserve(spare, count * 2 + 1), /buffered bytes limit exceeded/);
  reserve(spare, 0);
  reserve(spare, 0); // Removing an absent owner does not change the total.

  budget.charge();
  controller.abort(new Error("cancelled"));
  for (const owner of owners) reserve(owner, 0); // Cleanup survives exhausted work and cancellation.
  assert.equal(buffers.size, 0);
  reserve(spare, count * 4); // Cleanup released the entire allowance.
  assert.throws(() => reserve(rejected, 1), /buffered bytes limit exceeded/);
  reserve(spare, 0);
  assert.equal(buffers.size, 0);
  assert.equal(budget.remaining(), 0);
  assert.equal(visits, 0, "reservations must not traverse other owners");
  // One lookup and at most one mutation per update, plus the explicit reads above.
  assert.ok(get.mock.callCount() + set.mock.callCount() + remove.mock.callCount() <= updates * 2 + count);
});
