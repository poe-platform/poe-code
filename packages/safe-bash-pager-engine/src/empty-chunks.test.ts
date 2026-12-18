import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPagerCommand } from "./index.js";

function fixture(t: TestContext, name: "less" | "more") {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const output: Uint8Array[] = [];
  const totals: number[] = [];
  const context: CommandContext = {
    command: name, args: ["-s"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    inputBudget: { maxBytes: 1, check(total) { totals.push(total); } },
  };
  return { context, controller, output, totals };
}

for (const name of ["less", "more"] as const) {
  for (const count of [0, 3, 7]) {
    test(`${name} retains no empty chunks under a one-byte cap (${count} empties)`, async t => {
      const f = fixture(t, name);
      const empties = new Set<Uint8Array>(Array.from({ length: count }, () => new Uint8Array()));
      let closed = false;
      const stdin = (async function* () {
        try {
          yield* empties;
          yield Uint8Array.of(97);
        } finally { closed = true; }
      })();
      // Count actual retention in arrays, without a mock call log retaining the chunks itself.
      const push = Array.prototype.push;
      let retained = 0;
      Array.prototype.push = function (...items: unknown[]) {
        for (const item of items) if (item instanceof Uint8Array && empties.has(item)) retained++;
        return Reflect.apply(push, this, items);
      };
      let result;
      try {
        result = await createPagerCommand(name, { maxInputBytes: 1 }).execute({ ...f.context, stdin });
      } finally { Array.prototype.push = push; }
      assert.deepEqual(result, { exitCode: 0 });
      assert.equal(retained, 0, "empty producer chunks must not enter retained arrays");
      assert.deepEqual(f.totals, [...Array<number>(count).fill(0), 1]);
      assert.equal(Buffer.concat(f.output).toString(), "a");
      assert.equal(closed, true);
    });
  }

  test(`${name} closes an empty producer when input admission fails`, async t => {
    const f = fixture(t, name);
    const reason = new Error("input admission stopped");
    let reads = 0;
    let closed = false;
    const stdin = (async function* () {
      try {
        for (let index = 0; index < 7; index++) { reads++; yield new Uint8Array(); }
      } finally { closed = true; }
    })();
    const inputBudget = { maxBytes: 1, check(total: number) {
      f.totals.push(total);
      if (f.totals.length === 3) throw reason;
    } };
    await assert.rejects(async () => createPagerCommand(name, { maxInputBytes: 1 }).execute({ ...f.context, stdin, inputBudget }), error => error === reason);
    assert.equal(reads, 3);
    assert.deepEqual(f.totals, [0, 0, 0]);
    assert.equal(closed, true);
    assert.deepEqual(f.output, []);
  });

  test(`${name} yields and closes an immediately-ready empty producer on cancellation`, async t => {
    const f = fixture(t, name);
    const reason = new Error("empty producer cancelled");
    let reads = 0;
    let closed = false;
    const stdin = (async function* () {
      try {
        for (let index = 0; index < 256; index++) { reads++; yield new Uint8Array(); }
      } finally { closed = true; }
    })();
    const timer = setTimeout(() => f.controller.abort(reason), 0);
    t.after(() => clearTimeout(timer));
    await assert.rejects(async () => createPagerCommand(name, { maxInputBytes: 1 }).execute({ ...f.context, stdin }), error => error === reason);
    assert.ok(reads > 0 && reads < 256, `cancelled after ${reads} reads`);
    assert.equal(f.totals.length, reads);
    assert.ok(f.totals.every(total => total === 0));
    assert.equal(closed, true);
    assert.deepEqual(f.output, []);
  });
}
