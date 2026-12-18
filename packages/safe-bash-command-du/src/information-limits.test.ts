import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, type InvocationCleanup } from "safe-bash-contracts";
import { run, trace } from "./test-helpers.js";

const banner = "du (safe-bash virtual implementation)\n";

for (const [limit, args] of [
  ["maxArgumentBytes", ["--version"]],
  ["maxOutputBytes", ["--version"]],
  ["maxSteps", ["--version"]],
  ["maxArguments", ["--version", "unused"]],
] as const) {
  test(`--version obeys ${limit} before filesystem access`, async () => {
    const checked = trace(createMemoryFuseFileSystem());
    const result = await run(args, { limits: { [limit]: 1, ...(limit === "maxOutputBytes" ? {} : { maxOutputBytes: 128 }) } }, { fs: checked.fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(Buffer.byteLength(result.stdout + result.stderr) <= (limit === "maxOutputBytes" ? 1 : 128));
    if (limit !== "maxOutputBytes") assert.match(result.stderr, /limit exceeded/u);
    assert.deepEqual(checked.calls, []);
  });
}

test("--version retains its banner at exact argument, work and output limits", async () => {
  const checked = trace(createMemoryFuseFileSystem());
  const result = await run(["--version"], { limits: {
    maxArguments: 1, maxArgumentBytes: 9, maxSteps: 10, maxOutputBytes: Buffer.byteLength(banner),
  } }, { fs: checked.fs });
  assert.deepEqual(result, { exitCode: 0, stdout: banner, stderr: "" });
  assert.deepEqual(checked.calls, []);
});

test("version follows the owning parser's option values and terminator", async () => {
  assert.equal((await run(["--inodes", "--version"])).stdout, banner);
  assert.equal((await run(["--exclude", "--version", "--help"])).stdout.startsWith("Usage: du"), true);
  assert.equal((await run(["--", "--version"])).exitCode, 1);
  assert.equal((await run(["--version=invalid"])).exitCode, 1);
});

test("already cancelled --version preserves the reason and emits nothing", async () => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  controller.abort(reason);
  const checked = trace(createMemoryFuseFileSystem());
  let writes = 0;
  const sink = { async write() { writes++; } };
  await assert.rejects(run(["--version"], {}, { fs: checked.fs, signal: controller.signal, stdout: sink, stderr: sink }), error => error === reason);
  assert.equal(writes, 0);
  assert.deepEqual(checked.calls, []);
});

for (const cancel of [false, true]) {
  test(`blocked version output settles on ${cancel ? "cancellation" : "cleanup"}`, { timeout: 1000 }, async () => {
    const checked = trace(createMemoryFuseFileSystem());
    const controller = new AbortController();
    const reason = new FsError("EACCES");
    let cleanup: InvocationCleanup | undefined;
    let entered!: () => void;
    const writing = new Promise<void>(resolve => { entered = resolve; });
    const task = run(["--version"], {}, {
      fs: checked.fs, signal: controller.signal,
      registerCleanup(callback) { cleanup = callback; },
      stdout: { async write() { assert.ok(cleanup); entered(); return new Promise(() => {}); } },
    });
    const rejected = assert.rejects(task, error => cancel ? error === reason : error instanceof Error && error.message === "du invocation closed");
    await writing;
    if (cancel) controller.abort(reason);
    const first = cleanup!(), second = cleanup!();
    assert.equal(first, second);
    await Promise.all([first, second, rejected]);
    assert.deepEqual(checked.calls, []);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });
}
