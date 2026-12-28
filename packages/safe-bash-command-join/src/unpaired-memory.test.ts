import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { Budget, RecordReader } from "safe-bash-table-text-engine/table-text/internal";
import { createJoinCommand, type JoinLimits } from "./index.js";

for (const [flags, expected] of [
  [["-v1"], "b left\n"],
  [["-v2"], "c right\n"],
  [["-v1", "-v2"], "b left\nc right\n"],
] as const) test(`join ${flags.join(" ")} releases invisible duplicate rows on both sides`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/right", new TextEncoder().encode("a R\n".repeat(64) + "c right\n"));
  let live = 0, rows = 0, peakRows = 0;
  let stdout = "", stderr = "";
  const result = await createJoinCommand().execute({
    command: "join", args: [...flags, "-", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource("a L\n".repeat(64) + "b left\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(size) {
      live += size;
      // The leaf reserves 512 bytes for each row's field metadata.
      if (size === 512) { rows++; peakRows = Math.max(peakRows, rows); }
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        live -= size;
        if (size === 512) rows--;
      };
    } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(rows, 0);
  assert.equal(live, 0);
  assert.ok(peakRows <= 4, `retained ${peakRows} rows for invisible groups`);
});

for (const [limits, expectedReads, expectedStatus] of [
  [{}, 6, 0],
  [{ maxGroupBytes: 12, maxGroupRecords: 4, maxOutputBytes: 1 }, 6, 0],
  [{ maxGroupBytes: 11 }, 5, 1],
  [{ maxGroupRecords: 3 }, 5, 1],
] satisfies [Partial<JoinLimits>, number, number][]) {
  test(`join -v preserves group accounting and read order: ${JSON.stringify(limits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/right", new TextEncoder().encode("a R\na S\n"));
    const checks = t.mock.method(Budget.prototype, "check");
    const next = RecordReader.prototype.next;
    const readers = new Map<RecordReader, number>(), order: number[] = [];
    t.mock.method(RecordReader.prototype, "next", function (this: RecordReader) {
      if (!readers.has(this)) readers.set(this, readers.size);
      order.push(readers.get(this)!);
      return next.call(this);
    });
    let stdout = "", stderr = "";
    const result = await createJoinCommand({ limits }).execute({
      command: "join", args: ["-v1", "-v2", "-", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource("a L\na M\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, expectedStatus, stderr);
    assert.equal(stdout, "");
    assert.deepEqual(order, [0, 1, 0, 0, 1, 1].slice(0, expectedReads));
    assert.deepEqual(checks.mock.calls.filter(call => call.arguments[2] === "join group byte").map(call => call.arguments[0]), [3, 6, 9, 12]);
    assert.deepEqual(checks.mock.calls.filter(call => call.arguments[2] === "join group record").map(call => call.arguments[0]), limits.maxGroupBytes === 11 ? [1, 2, 3] : [1, 2, 3, 4]);
    if (expectedStatus) assert.match(stderr, /join group (byte|record) limit exceeded/);
    else assert.equal(stderr, "");
  });
}

for (const side of [1, 2]) for (const failure of ["read", "abort", "sink"] as const) {
  test(`join -v${side} releases invisible groups after ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/other", new TextEncoder().encode("a other\n"));
    const controller = new AbortController(), reason = new Error("stop unpaired join");
    let live = 0, closed = false, stderr = "";
    const stdin = (async function* () {
      try {
        for (let index = 0; index < 4; index++) yield new TextEncoder().encode("a duplicate\n");
        if (failure === "sink") yield new TextEncoder().encode("z only\n");
        else {
          if (failure === "abort") controller.abort(reason);
          throw reason;
        }
      } finally { closed = true; }
    })();
    const execute = async () => createJoinCommand().execute({
      command: "join", args: [`-v${side}`, ...(side === 1 ? ["-", "/other"] : ["/other", "-"])],
      cwd: "/", env: { LC_ALL: "C" }, fs, stdin, signal: controller.signal,
      stdout: { async write() { assert.equal(failure, "sink"); throw reason; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(size) {
        live += size;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= size; };
      } },
    });
    if (failure === "abort") await assert.rejects(execute, error => error === reason);
    else {
      assert.equal((await execute()).exitCode, 1);
      assert.notEqual(stderr, "");
    }
    assert.equal(closed, true);
    assert.equal(live, 0);
  });
}
