import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

function context(args: string[]): CommandContext {
  return {
    command: "find", args, cwd: "/", env: {},
    fs: new Proxy(createMemoryFuseFileSystem(), {
      get() { assert.fail("diagnostic help must not access the filesystem"); },
    }),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    async invoke() { assert.fail("help must not execute commands"); },
  };
}

for (const args of [
  ["-D", "help"],
  ["-L", "-D", "help", "/missing", "-newer", "/reference", "-fprint", "/output"],
  ["-D", "tree", "-D", "help", "-files0-from", "-", "-exec", "probe", "{}", ";"],
]) test(`find ${args.join(" ")} explains virtual diagnostics without filesystem access`, async () => {
  let stdout = "";
  const result = await createFindCommand().execute({ ...context(args),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(stdout.startsWith("find: supported virtual diagnostic modes (-D MODE):\n"));
  assert.ok(stdout.includes("  help  Show this help without accessing the filesystem.\n"));
  assert.ok(stdout.includes("  tree  Print the expression tree to stderr in evaluation order (no optimizer).\n"));
});

for (const args of [["-D", "unknown"], ["-D"], ["/", "-D", "help"]]) {
  test(`find rejects invalid diagnostic arguments: ${args.join(" ")}`, async () => {
    let stderr = "";
    const result = await createFindCommand().execute({ ...context(args),
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 2);
    assert.notEqual(stderr, "");
  });
}

for (const outcome of ["success", "failure", "cancel"] as const) {
  test(`find diagnostic help awaits output and releases memory on ${outcome}`, async () => {
    let start!: () => void, write!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const writable = new Promise<void>(resolve => { write = resolve; });
    const controller = new AbortController();
    const reason = new Error("cancel help");
    let held = 0, writes = 0, finished = false;
    const result = Promise.resolve(createFindCommand().execute({ ...context(["-D", "help"]),
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      stdout: { async write(bytes) {
        writes++;
        assert.ok(bytes.length <= held);
        start();
        await writable;
        if (outcome === "failure") throw new FsError("EPIPE");
        if (outcome === "cancel") controller.abort(reason);
      } },
    }));
    void result.then(() => { finished = true; }, () => { finished = true; });
    await Promise.race([started, result.then(() => {
      assert.fail("help must write output before finishing");
    })]);
    assert.equal(finished, false);
    assert.ok(held > 0);
    write();
    if (outcome === "cancel") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, outcome === "success" ? 0 : 141);
    assert.equal(writes, 1);
    assert.equal(held, 0);
  });
}

test("find diagnostic help preserves cancellation before output or admission", async () => {
  const reason = new Error("already cancelled");
  await assert.rejects(async () => createFindCommand().execute({ ...context(["-D", "help"]),
    signal: AbortSignal.abort(reason),
    memoryBudget: { reserve() { assert.fail("unexpected admission"); } },
  }), error => error === reason);
});
