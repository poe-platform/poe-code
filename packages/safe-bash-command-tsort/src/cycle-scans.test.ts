import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createTsortCommand } from "./index.js";
import { Budget } from "./internal.js";

async function run(input: string, maxWork = Infinity, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createTsortCommand({ limits: { maxWork } }).execute({
      command: "tsort", args: [], cwd: "/", env: { LC_ALL: "C" }, fs, signal,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString("latin1"); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString("latin1"); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

const names = Array.from({ length: 64 }, (_, i) => String(i).padStart(3, "0"));
const independent = names.map(name => `${name}a ${name}b\n${name}b ${name}a\n`).join("");

test("independent cycles retain charged work and checkpoints without admitting every skipped node separately", async t => {
  let work = 0, calls = 0;
  const checkpoints: number[] = [];
  const charge = Budget.prototype.charge, checkpoint = Budget.prototype.checkpointWork;
  t.mock.method(Budget.prototype, "charge", function (this: Budget, amount = 1) {
    charge.call(this, amount);
    work += amount;
    calls++;
  });
  t.mock.method(Budget.prototype, "checkpointWork", function (this: Budget) {
    const result = checkpoint.call(this);
    if (result) checkpoints.push(work);
    return result;
  });
  assert.deepEqual(await run(independent), {
    exitCode: 1,
    stdout: names.map(name => `${name}a\n${name}b\n`).join(""),
    stderr: names.map(name => `tsort: -: input contains a loop:\ntsort: ${name}a\ntsort: ${name}b\n`).join(""),
  });
  assert.equal(work, 32836);
  assert.deepEqual(checkpoints, [4096, 8192, 12288, 16384, 20480, 24576, 28672, 32768]);
  assert.ok(calls < 15000, `${calls} individual work admissions`);
});

test("cycle removal preserves every work-limit output and diagnostic boundary", async () => {
  const input = "a b b a c d d c e f f g g e h h a b";
  // Recorded before batching scans, including the duplicate a -> b edge.
  const output: [number, string][] = [[168, "h"], [200, "a"], [204, "b"], [236, "c"], [239, "d"], [285, "e"], [288, "f"], [291, "g"]];
  const loop = "tsort: -: input contains a loop:\n";
  const diagnostics: [number, string][] = [[168, loop], [187, "tsort: a\n"], [188, "tsort: b\n"], [204, loop],
    [223, "tsort: c\n"], [224, "tsort: d\n"], [239, loop], [271, "tsort: e\n"], [272, "tsort: f\n"], [273, "tsort: g\n"]];
  for (let maxWork = 160; maxWork <= 292; maxWork++) {
    assert.deepEqual(await run(input, maxWork), {
      exitCode: 1,
      stdout: output.filter(([work]) => work <= maxWork).map(([, name]) => `${name}\n`).join(""),
      stderr: diagnostics.filter(([work]) => work <= maxWork).map(([, text]) => text).join("")
        + (maxWork < 291 ? "tsort: work limit exceeded\n" : ""),
    }, `maxWork=${maxWork}`);
  }
});

test("cancellation at a cycle scan checkpoint propagates the caller's reason", async t => {
  const controller = new AbortController(), reason = new Error("stop cycle scan");
  const checkpoint = Budget.prototype.checkpointWork;
  let turns = 0;
  t.mock.method(Budget.prototype, "checkpointWork", function (this: Budget) {
    const result = checkpoint.call(this);
    if (result && ++turns === 4) queueMicrotask(() => controller.abort(reason));
    return result;
  });
  await assert.rejects(run(independent, Infinity, controller.signal), error => error === reason);
  assert.equal(turns, 4);
});
