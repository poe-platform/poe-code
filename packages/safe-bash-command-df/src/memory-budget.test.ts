import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDfCommand, type DfMountEntry } from "./index.js";

const mount: DfMountEntry = {
  source: "disk", fstype: "vfs", target: "/", totalBytes: 8192,
  usedBytes: 2048, totalInodes: 10, usedInodes: 2,
};

function fixture(args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const output: string[] = [];
  const reservations: number[] = [];
  let live = 0, releases = 0;
  const context: CommandContext = {
    command: "df", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      assert.ok(live >= 2 * text.length + bytes.byteLength, "table and UTF-8 bytes remain admitted during write");
      output.push(text);
    } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      reservations.push(bytes);
      live += bytes;
      let released = false;
      return () => {
        assert.equal(released, false, "release is called once");
        released = true;
        live -= bytes;
        releases++;
      };
    } },
  };
  return { context, controller, output, reservations,
    assertReleased() { assert.equal(live, 0); assert.equal(releases, reservations.length); },
  };
}

test("df refuses a configured root table when shared memory admission is denied", async () => {
  const run = fixture();
  const reason = { memory: "denied" };
  try {
    await assert.rejects(async () => createDfCommand({ mounts: [mount] }).execute({
      ...run.context, stdout: { async write() { assert.fail("denied table was published"); } },
      memoryBudget: { reserve() { throw reason; } },
    }), error => error === reason);
    assert.deepEqual(run.output, []);
  } finally { await run.context.fs.destroy(); }
});

test("df admits padded Unicode tables and totals, and unwinds every refused allocation", async () => {
  const mounts = [mount, { ...mount, source: "磁😀e\u0301".repeat(20), target: "/wide" },
    { ...mount, source: "short", target: "/other" }];
  const command = createDfCommand({ mounts });
  const run = fixture(["--output=source,size,target", "--total"]);
  try {
    assert.deepEqual(await command.execute(run.context), { exitCode: 0 });
    assert.ok(run.reservations.length > 0);
    assert.equal(run.output.join("").split("\n").length, 6);
    assert.ok(run.output.join("").includes("total"));
    run.assertReleased();
    for (let denied = 0; denied < run.reservations.length; denied++) {
      const failure = fixture(["--output=source,size,target", "--total"]);
      const reason = { denied };
      let calls = 0;
      try {
        await assert.rejects(async () => command.execute({
          ...failure.context, memoryBudget: { reserve(bytes) {
            if (calls++ === denied) throw reason;
            return failure.context.memoryBudget!.reserve(bytes);
          } },
        }), error => error === reason);
        assert.deepEqual(failure.output, []);
        failure.assertReleased();
      } finally { await failure.context.fs.destroy(); }
    }
  } finally { await run.context.fs.destroy(); }
});

for (const outcome of ["success", "sink failure", "cancellation"] as const) {
  test(`df holds reservations until the sink settles: ${outcome}`, async () => {
    const run = fixture();
    const reason = { outcome };
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    let writing!: () => void;
    const started = new Promise<void>(resolve => { writing = resolve; });
    const execution = createDfCommand({ mounts: [mount] }).execute({
      ...run.context, stdout: { async write(bytes) {
        await run.context.stdout.write(bytes);
        writing();
        await pending;
        if (outcome === "sink failure") throw reason;
        run.context.signal.throwIfAborted();
      } },
    });
    try {
      await Promise.race([started, execution]);
      assert.ok(run.reservations.length > 0);
      if (outcome === "cancellation") run.controller.abort(reason);
      finish();
      if (outcome === "success") assert.deepEqual(await execution, { exitCode: 0 });
      else await assert.rejects(async () => execution, error => error === reason);
      run.assertReleased();
    } finally { finish(); await run.context.fs.destroy(); }
  });
}

test("df releases table storage when cancelled during admission, before encoding", async (t) => {
  const run = fixture();
  const reason = { cancelled: true };
  const encode = t.mock.method(TextEncoder.prototype, "encode", () => {
    assert.fail("cancelled table must not be encoded");
  });
  try {
    await assert.rejects(async () => createDfCommand({ mounts: [mount] }).execute({
      ...run.context, memoryBudget: { reserve(bytes) {
        const release = run.context.memoryBudget!.reserve(bytes);
        run.controller.abort(reason);
        return release;
      } },
    }), error => error === reason);
    assert.equal(encode.mock.callCount(), 0);
    assert.deepEqual(run.output, []);
    run.assertReleased();
  } finally { await run.context.fs.destroy(); }
});

test("df static default columns retain memory admission, cancellation and output failures", async () => {
  const command = createDfCommand({ limits: { maxVisitedEntries: 1 } });
  const run = fixture(["--output=source", "/"]);
  try {
    assert.deepEqual(await command.execute(run.context), { exitCode: 0 });
    assert.deepEqual(run.output, ["Filesystem\nsandbox-vfs\n"]);
    assert.ok(run.reservations.length > 0);
    run.assertReleased();
    for (const outcome of ["memory", "cancellation", "output"] as const) {
      const failure = fixture(["--output=source", "/"]);
      const reason = { outcome };
      try {
        await assert.rejects(async () => command.execute({
          ...failure.context,
          memoryBudget: { reserve(bytes) {
            if (outcome === "memory" && failure.reservations.length === 1) throw reason;
            const release = failure.context.memoryBudget!.reserve(bytes);
            if (outcome === "cancellation") failure.controller.abort(reason);
            return release;
          } },
          stdout: { async write() {
            assert.equal(outcome, "output", "admission refusal must precede output");
            throw reason;
          } },
        }), error => error === reason);
        assert.deepEqual(failure.output, []);
        assert.ok(failure.reservations.length > 0);
        failure.assertReleased();
      } finally { await failure.context.fs.destroy(); }
    }
  } finally { await run.context.fs.destroy(); }
});
