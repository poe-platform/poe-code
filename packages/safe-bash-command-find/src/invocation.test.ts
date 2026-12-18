import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";
import { createFindInvocation } from "./invocation.js";

test("find retires a failed execdir batch and continues with later roots", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/a", "/b", "/c"]) {
    await mkdirFusePath(fs, directory);
    await writeFuseFile(fs, `${directory}/x`, new Uint8Array());
  }
  const calls: unknown[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/a/x", "/b/x", "/c/x", "-execdir", "record", "{}", "+"],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args, options) {
      calls.push([command, options!.cwd, [...args]]);
      if (calls.length === 1) throw new FsError("EIO");
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /EIO/);
  // The failed flush interrupts /b's evaluation; traversal resumes at /c.
  assert.deepEqual(calls, [["record", "/a", ["./x"]], ["record", "/c", ["./x"]]]);
});

for (const cancelled of [false, true]) {
  test(`find cleanup never retries a rejected batch with cancellation=${cancelled}`, async () => {
    const controller = new AbortController();
    const failure = new FsError("EIO");
    const context: CommandContext = {
      command: "find", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    const flushes: (() => Promise<void>)[] = [];
    let calls = 0;
    const invocation = createFindInvocation(context, async () => {
      calls++;
      if (cancelled) controller.abort(failure);
      throw failure;
    }, createCommandArguments(["record", "{}"]), ["record", "{}"], "+", flushes, () => {});
    await invocation({ display: "/a/x", path: "/a/x" });
    await assert.rejects(flushes[0]!, error => error === failure);
    await flushes[0]!();
    assert.equal(calls, 1);
  });
}

for (const [display, count] of [["/x", 1000], [`/${"é".repeat(16383)}`, 2]] as const) {
  test(`find preserves the ${count === 1000 ? "1000-name" : "65536-byte"} batch boundary`, async () => {
    const context: CommandContext = {
      command: "find", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    const flushes: (() => Promise<void>)[] = [];
    const batches: number[] = [];
    const invocation = createFindInvocation(context, async child => {
      batches.push(child.args.length);
      assert.ok(child.args.every(argument => argument === display));
      return { exitCode: 0 };
    }, createCommandArguments(["record", "{}"]), ["record", "{}"], "+", flushes, () => {});
    for (let index = 0; index < count; index++) await invocation({ display, path: display });
    assert.deepEqual(batches, []);
    await invocation({ display, path: display });
    assert.deepEqual(batches, [count]);
    await flushes[0]!();
    await flushes[0]!();
    assert.deepEqual(batches, [count, 1]);
  });
}
