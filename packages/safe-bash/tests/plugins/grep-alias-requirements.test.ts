import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommandSupport } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createGrepCommand } from "../../src/commands/grep/index.js";
import { createEgrepCommand } from "../../src/commands/egrep/index.js";
import { createFgrepCommand } from "../../src/commands/fgrep/index.js";
import { createRgrepCommand } from "../../src/commands/rgrep/index.js";

test("bundled grep aliases expose the shared grep filesystem requirements", () => {
  const grep = createGrepCommand();
  const fs = createMemoryFuseFileSystem();
  const support = evaluateCommandSupport(grep, fs);
  assert.equal(support.declared, true);
  assert.ok(support.modes.length > 0);
  for (const command of [createEgrepCommand(), createFgrepCommand(), createRgrepCommand()]) {
    assert.equal(command.filesystemRequirements, grep.filesystemRequirements, command.name);
    assert.deepEqual(evaluateCommandSupport(command, fs), support, command.name);
  }
});
