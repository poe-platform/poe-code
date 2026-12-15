import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { preflightOperands } from "./commands/filesystem-operands.js";

function context(signal = new AbortController().signal): CommandContext {
  return { command: "cp", args: [], fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const code of ["EACCES", "EPERM", "EROFS", "ENOTSUP", "ENOENT", "EFBIG"] as const) {
  test(`preflight leaves ${code} reporting to per-operand execution`, async () => {
    const invocation = context();
    const checked: string[] = [];
    try {
      await preflightOperands(invocation, ["before", "denied", "later"], async operand => {
        checked.push(operand);
        if (operand === "denied") throw new FsError(code, { path: operand });
      });
      assert.deepEqual(checked, ["before", "denied", "later"]);
    } finally { await invocation.fs.destroy(); }
  });
}

test("preflight stops at cancellation and preserves its reason", async () => {
  const controller = new AbortController();
  const invocation = context(controller.signal);
  const checked: string[] = [];
  try {
    await assert.rejects(preflightOperands(invocation, ["denied", "later"], async operand => {
      checked.push(operand);
      controller.abort(false);
      throw new FsError("EACCES", { path: operand });
    }), reason => reason === false);
    assert.deepEqual(checked, ["denied"]);
  } finally { await invocation.fs.destroy(); }
});
