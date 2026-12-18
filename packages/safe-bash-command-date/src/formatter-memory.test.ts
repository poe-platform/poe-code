import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";

function fixture(args: string[] = ["-d", "@0", "+é🙂%Y"], input = "") {
  const values = createCommandArguments(args);
  const controller = new AbortController();
  let live = 0, peak = 0, stdout = "", stderr = "", calls = 0;
  const context: CommandContext = {
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: controller.signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      peak = Math.max(peak, live);
      calls++;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
  };
  return { context, controller,
    get live() { return live; }, get peak() { return peak; }, get calls() { return calls; },
    get stdout() { return stdout; }, get stderr() { return stderr; } };
}

for (const format of ["é%Y", "%Y%m%d"]) {
  test(`date forwards formatter denial unchanged for ${format}`, async () => {
    const run = fixture(["-d", "@0", "+" + format]);
    const reason = { denied: true };
    await assert.rejects(async () => createDateCommand().execute({ ...run.context,
      memoryBudget: { reserve() { throw reason; } },
    }), error => error === reason);
    assert.equal(run.stdout, "");
    assert.equal(run.stderr, "");
  });
}

for (const outcome of ["success", "output failure", "cancellation"] as const) {
  test(`date retains the formatted value through asynchronous ${outcome}`, async () => {
    const run = fixture();
    const reason = { outcome };
    let writes = 0;
    const execute = async () => createDateCommand().execute({ ...run.context, stdout: { async write(bytes) {
      writes++;
      assert.equal(Buffer.from(bytes).toString(), "é🙂1970\n");
      assert.equal(run.live, "é🙂1970\n".length * 2);
      await Promise.resolve();
      assert.equal(run.live, "é🙂1970\n".length * 2);
      if (outcome === "output failure") throw reason;
      if (outcome === "cancellation") run.controller.abort(reason);
    } } });
    if (outcome === "success") assert.equal((await execute()).exitCode, 0);
    else await assert.rejects(execute, error => error === reason);
    assert.equal(writes, 1);
    assert.equal(run.live, 0);
  });
}

test("date releases the result when cumulative batch output is denied", async () => {
  const run = fixture(["-f", "-", "+%Y"], "@0\n@1\n");
  await assert.rejects(async () => createDateCommand({ limits: { maxOutputBytes: 5 } }).execute(run.context), /output limit exceeded/);
  assert.equal(run.stdout, "1970\n");
  assert.equal(run.live, 0);
});

test("date retires formatter state independently for every batch record", async () => {
  let peak = 0, calls = 0;
  for (const count of [1, 8, 16, 32]) {
    const run = fixture(["-f", "-", "+é🙂%Y"], "@0\n".repeat(count));
    assert.equal((await createDateCommand().execute(run.context)).exitCode, 0);
    assert.equal(run.stdout, "é🙂1970\n".repeat(count));
    peak ||= run.peak;
    calls ||= run.calls;
    assert.equal(run.peak, peak);
    assert.equal(run.calls, calls * count);
    assert.equal(run.live, 0);
  }
});

for (const fail of [false, true]) {
  test(`date debug formatter storage survives diagnostic output (failure=${fail})`, async () => {
    const run = fixture(["--debug", "-d", "@0", "+%Y"]);
    const reason = { diagnostic: true };
    let finals = 0;
    const execute = async () => createDateCommand().execute({ ...run.context, stderr: { async write(bytes) {
      if (!Buffer.from(bytes).toString().startsWith("date: final:")) return;
      finals++;
      assert.ok(run.live > 0);
      await Promise.resolve();
      assert.ok(run.live > 0);
      if (fail) throw reason;
    } } });
    if (fail) await assert.rejects(execute, error => error === reason);
    else assert.equal((await execute()).exitCode, 0);
    assert.equal(finals, fail ? 1 : 2);
    assert.equal(run.live, 0);
  });
}
