import assert from "node:assert/strict";
import test from "node:test";
import { createLocaleCommand } from "../../src/commands/locale/index.js";
import { createBytePipe, createCommandArguments, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled locale admits repeated category output through the caller's memory ledger", async () => {
  const reason = new Error("caller memory exhausted");
  let live = 0;
  let writes = 0;
  const context: CommandContext = {
    command: "locale", args: createCommandArguments(["-ck", "LC_TIME", "LC_TIME"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { assert.ok(live >= bytes.byteLength); writes++; } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    signal: new AbortController().signal,
    memoryBudget: { reserve() { throw reason; } },
  };
  const command = createLocaleCommand();
  await assert.rejects(async () => command.execute(context), error => error === reason);
  assert.equal(writes, 0);
  assert.deepEqual(await command.execute({
    ...context,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      assert.ok(live <= 8192);
      return () => { live -= bytes; };
    } },
  }), { exitCode: 0 });
  assert.ok(writes > 0);
  assert.equal(live, 0);
});
