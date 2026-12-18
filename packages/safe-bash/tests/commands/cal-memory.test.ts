import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommands } from "../../src/commands/cal/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled calendars share the shell memory budget and retire each row", async t => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    commands: new CommandRegistry(createCalCommands()),
  });
  t.after(() => shell.dispose());
  let writes = 0;
  for (const command of ["cal", "ncal"]) {
    await assert.rejects(shell.exec(`${command} -n 2 9 2026`, {
      limits: { maxMemoryBytes: 1024 },
      stdout: { async write() { writes++; } },
    }), { limit: "maxMemoryBytes" });
  }
  assert.equal(writes, 0);
  const result = await shell.exec("cal -n 12 1 2026; ncal -n 12 1 2026", {
    limits: { maxMemoryBytes: 32768 },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("January 2026").length - 1, 2);
  assert.equal(result.stdout.split("December 2026").length - 1, 2);
});
