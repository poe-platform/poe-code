import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { define, eachOperand, input, output } from "./internal.js";

for (const outcome of ["pipe", "missing", "cancel"] as const) {
  test(`eachOperand handles ${outcome} and releases retained input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const path of ["/a", "/b", "/z"]) await writeFuseFile(fs, path, Uint8Array.of(1));
    const open = t.mock.method(fs, "open");
    const release = t.mock.method(fs, "release");
    const controller = new AbortController();
    const reason = new Error("cancelled");
    const writes = t.mock.fn(async () => {
      if (outcome === "cancel") controller.abort(reason);
      if (outcome !== "missing") throw new FsError("EPIPE");
    });
    const diagnostics = t.mock.fn(async () => {});
    const context: CommandContext = {
      command: "test", args: outcome === "missing" ? ["/missing", "/a", "/b"] : ["/a", "/b", "/z"],
      fs, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
      stdout: { write: writes }, stderr: { write: diagnostics },
    };
    const visited: string[] = [];
    const command = define("test", async context => eachOperand(context, context.args, async operand => {
      visited.push(operand);
      for await (const bytes of input(context, operand)) await output(context, bytes);
    }));
    const result = command.execute(context);
    if (outcome === "cancel") await assert.rejects(async () => result, error => error === reason);
    else assert.equal((await result).exitCode, outcome === "pipe" ? 141 : 1);
    assert.deepEqual(visited, outcome === "missing" ? context.args : ["/a"]);
    assert.equal(writes.mock.callCount(), outcome === "missing" ? 2 : 1);
    assert.equal(diagnostics.mock.callCount(), outcome === "missing" ? 1 : 0);
    assert.equal(open.mock.callCount(), outcome === "missing" ? 2 : 1);
    assert.equal(release.mock.callCount(), open.mock.callCount());
  });
}
