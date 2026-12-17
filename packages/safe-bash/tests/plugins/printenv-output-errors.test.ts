import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { printenvCommands } from "../../src/commands/printenv/index.js";

test("published printenv returns status 2 when shell output fails", async () => {
 const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "visible" } }).use(printenvCommands());
 try {
  const result = await shell.exec("printenv VALUE", {
   stdout: { async write() { throw new FsError("ENOSPC", { message: "No space left on device" }); } },
  });
  assert.equal(result.exitCode, 2);
  // Shell capture retains the attempted bytes before forwarding them to the sink.
  assert.equal(result.stdout, "visible\n");
  assert.equal(result.stderr, "printenv: write error: ENOSPC: No space left on device\n");
  const next = await shell.exec("printenv VALUE MISSING");
  assert.equal(next.exitCode, 1);
  assert.equal(next.stdout, "visible\n");
  assert.equal(next.stderr, "");
  await assert.rejects(shell.exec("printenv VALUE", { limits: { maxOutputBytes: 2 } }),
   error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
 } finally { await shell.dispose(); }
});
