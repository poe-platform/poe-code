import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry } from "../../src/contracts/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import cases from "./positional-slice-boundary.json" with { type: "json" };

// Recorded GNU Bash 5.2.21 outputs with LC_ALL=C and argv[0]=virtual-bash.
for (const middleware of [false, true]) {
  for (const { source, stdout } of cases) {
    test(`positional slice boundary (middleware: ${middleware}): ${source}`, async context => {
      const shell = new Shell({
        fs: createMemoryFuseFileSystem(),
        commands: new CommandRegistry(basicCommands()),
        cwd: "/",
        env: { LC_ALL: "C" },
      });
      context.after(() => shell.dispose());
      if (middleware) shell.use((_context, next) => next());
      const result = await shell.exec(source);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
    });
  }
}
