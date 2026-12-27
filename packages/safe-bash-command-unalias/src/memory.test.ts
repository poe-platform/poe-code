import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { CommandContext } from "safe-bash-contracts";
import { createUnaliasCommand } from "./index.js";

for (const args of [[], ["--help"], ["-x"], ["missing", "a"]]) {
  test(`unalias refuses output memory before writing ${JSON.stringify(args)}`, async () => {
    const reason = { refused: true };
    const aliases = new Map([["a", "old"]]);
    let reservations = 0;
    const sink = { write() { assert.fail("unadmitted output"); } };
    const context = { args, signal: new AbortController().signal, stdout: sink, stderr: sink,
      memoryBudget: { reserve(bytes: number) {
        assert.ok(bytes > 0);
        reservations++;
        throw reason;
      } },
    } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(context), error => error === reason);
    assert.equal(reservations, 1);
    assert.deepEqual([...aliases], [["a", "old"]]);
  });

  for (const completion of ["sync", "throw", "resolve", "reject", "abort-resolve", "abort-reject"] as const) {
    test(`unalias retains output memory until ${completion} for ${JSON.stringify(args)}`, async () => {
      const controller = new AbortController();
      const pending = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const failure = { sink: true };
      const reason = { cancelled: true };
      let live = 0;
      let releases = 0;
      let retained: Uint8Array | undefined;
      const sink = { write(bytes: Uint8Array) {
        retained = bytes;
        started.resolve();
        assert.equal(live, bytes.byteLength);
        if (completion === "throw") throw failure;
        if (completion === "sync") return;
        return pending.promise;
      } };
      const context = { args, signal: controller.signal, stdout: sink, stderr: sink,
        memoryBudget: { reserve(bytes: number) {
          assert.equal(live, 0);
          live += bytes;
          return () => { live -= bytes; releases++; };
        } },
      } as CommandContext;
      let outcome: unknown = "pending";
      const task = Promise.resolve(createUnaliasCommand({ aliases: new Map([["a", "old"]]) }).execute(context))
        .then(value => { outcome = value; }, error => { outcome = error; });
      await started.promise;
      const snapshot = retained!.slice();
      const abort = completion.startsWith("abort-");
      try {
        if (abort) {
          controller.abort(reason);
          await setImmediate();
          assert.equal(outcome, reason);
          assert.equal(live, retained!.byteLength);
          assert.equal(releases, 0);
          assert.deepEqual(retained, snapshot);
        } else if (completion === "resolve" || completion === "reject") {
          await setImmediate();
          assert.equal(outcome, "pending");
          assert.equal(live, retained!.byteLength);
        }
      } finally {
        if (completion.endsWith("reject")) pending.reject(failure);
        else pending.resolve();
        await task;
        await setImmediate();
      }
      assert.equal(live, 0);
      assert.equal(releases, 1);
      assert.deepEqual(retained, snapshot);
      if (abort) assert.equal(outcome, reason);
      else if (completion === "throw" || completion === "reject") assert.equal(outcome, failure);
      else assert.deepEqual(outcome, { exitCode: args[0] === "missing" ? 1 : 2 });
    });
  }
}

test("unalias bounds admitted output chunks and preserves Unicode", async () => {
  // Put a surrogate pair across the first 16 KiB text boundary.
  const name = "x".repeat(16_374) + "😀é中".repeat(20_000) + "\ud800";
  let live = 0;
  let peak = 0;
  let writes = 0;
  let output = "";
  const context = { args: [name], signal: new AbortController().signal,
    memoryBudget: { reserve(bytes: number) {
      assert.equal(live, 0);
      live += bytes;
      peak = Math.max(peak, live);
      assert.ok(live <= 3 * 16_384);
      return () => { live -= bytes; };
    } },
    stderr: { async write(bytes: Uint8Array) {
      assert.equal(live, bytes.byteLength);
      writes++;
      output += new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      await Promise.resolve();
      assert.equal(live, bytes.byteLength);
    } },
  } as CommandContext;
  assert.deepEqual(await createUnaliasCommand().execute(context), { exitCode: 1 });
  assert.equal(output, `unalias: ${name.toWellFormed()}: not found\n`);
  assert.ok(writes > 1);
  assert.ok(peak > 0);
  assert.equal(live, 0);
});
