import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createCallerCommand } from "./index.js";

const frames = [{ line: 12, name: "外😀", file: "/é\ud800" }];
const cases = [
  { args: [], output: "12 /é\ud800\n", exitCode: 0, temporaryBytes: 50 },
  { args: ["0"], output: "12 外😀 /é\ud800\n", exitCode: 0, temporaryBytes: 50 },
  { args: ["bad😀"], output: "caller: bad😀: invalid number\ncaller: usage: caller [expr]\n", exitCode: 2, temporaryBytes: 0 },
  { args: ["-外ignored"], output: "caller: -外: invalid option\ncaller: usage: caller [expr]\n", exitCode: 2, temporaryBytes: 4 },
];

for (const args of [...cases.map(row => row.args), ["--help"]]) {
  test(`caller propagates refused memory admission without writes: ${JSON.stringify(args)}`, async () => {
    const reason = new Error("memory refused");
    let reservations = 0;
    const context = { args, signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdout: { write() { assert.fail("stdout before admission"); } },
      stderr: { write() { assert.fail("stderr before admission"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({ frames }).execute(context), error => error === reason);
    assert.equal(reservations, 1);
  });
}

for (const row of cases) {
  for (const outcome of ["success", "reject", "throw", "abort"] as const) {
    test(`caller retains admitted output until ${outcome}: ${JSON.stringify(row.args)}`, async () => {
      const controller = new AbortController();
      const reason = new Error(outcome);
      const pending = Promise.withResolvers<void>();
      const written = Promise.withResolvers<void>();
      const reservations: number[] = [];
      let live = 0;
      let writes = 0;
      const outputBytes = new TextEncoder().encode(row.output);
      const sink = { write(bytes: Uint8Array) {
        writes++;
        assert.deepEqual(bytes, outputBytes);
        assert.ok(reservations.includes(row.output.length * 2 + outputBytes.length), "exact UTF-16 text plus UTF-8 bytes admission");
        assert.equal(live, row.output.length * 2 + outputBytes.length + row.temporaryBytes, "borrowed frame and argument strings are not charged separately");
        written.resolve();
        if (outcome === "throw") throw reason;
        return pending.promise;
      } };
      const context = { args: row.args, signal: controller.signal, stdout: sink, stderr: sink,
        memoryBudget: { reserve(bytes: number) {
          reservations.push(bytes);
          live += bytes;
          let released = false;
          return () => {
            assert.equal(released, false, "release exactly once");
            released = true;
            live -= bytes;
          };
        } },
      } as unknown as CommandContext;
      const command = createCallerCommand({ frames, limits: { maxOutputBytes: outputBytes.length } });
      const result = Promise.resolve(command.execute(context));
      const checked = outcome === "success"
        ? result.then(value => assert.equal(value.exitCode, row.exitCode))
        : assert.rejects(result, error => error === reason);
      await written.promise;
      if (outcome !== "throw") {
        assert.ok(live > 0);
        if (outcome === "abort") {
          controller.abort(reason);
          await Promise.resolve();
          assert.ok(live > 0, "pending sink still owns the encoded bytes after cancellation");
          pending.resolve();
        } else if (outcome === "reject") pending.reject(reason);
        else pending.resolve();
      }
      await checked;
      assert.equal(writes, 1);
      assert.equal(live, 0);
    });
  }
}

test("caller admits only encoding for borrowed help and releases it after cancellation", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled help");
  let live = 0;
  const context = { args: ["--help"], signal: controller.signal,
    memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } },
    stdout: { async write(bytes: Uint8Array) { assert.equal(live, bytes.length); controller.abort(reason); } },
  } as unknown as CommandContext;
  await assert.rejects(async () => createCallerCommand().execute(context), error => error === reason);
  assert.equal(live, 0);
});

test("caller rejects oversized UTF-8 output before reserving output memory", async () => {
  for (const row of cases) {
    const reservations: number[] = [];
    let live = 0;
    const context = { args: row.args, signal: new AbortController().signal,
      memoryBudget: { reserve(bytes: number) { reservations.push(bytes); live += bytes; return () => { live -= bytes; }; } },
      stdout: { write() { assert.fail("oversized stdout"); } },
      stderr: { write() { assert.fail("oversized stderr"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({ frames,
      limits: { maxOutputBytes: new TextEncoder().encode(row.output).length - 1 },
    }).execute(context), /output limit/);
    assert.equal(live, 0);
    assert.ok(reservations.every(bytes => bytes <= 50), "only bounded scalar formatting may be admitted");
  }
});

for (const args of [["0"], ["-x"]]) {
  test(`caller releases temporary formatting when output admission fails: ${JSON.stringify(args)}`, async () => {
    const reason = new Error("output refused");
    let calls = 0;
    let live = 0;
    const context = { args, signal: new AbortController().signal,
      memoryBudget: { reserve(bytes: number) {
        if (++calls === 2) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
      stdout: { write() { assert.fail("stdout before output admission"); } },
      stderr: { write() { assert.fail("stderr before output admission"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({ frames }).execute(context), error => error === reason);
    assert.equal(calls, 2);
    assert.equal(live, 0);
  });
}
