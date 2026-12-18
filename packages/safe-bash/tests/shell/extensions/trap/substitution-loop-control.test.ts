import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
for (const action of ["break", "continue"]) {
  for (const producer of ["false", "(exit 7)"]) {
    test(`inherited ERR ${action} preserves failed substitution: ${producer}`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(`
        set -E
        trap 'echo "err:$?" >&2; ${action}' ERR
        for i in 1 2; do
          echo "start:$i"
          value=$(${producer}; echo unreachable)
          echo publish
        done
        echo finished
      `);
      const status = producer === "false" ? 1 : 7;
      const iterations = action === "break" ? 1 : 2;
      assert.equal(result.stdout, action === "break" ? "start:1\nfinished\n" : "start:1\nstart:2\nfinished\n");
      assert.equal(result.stderr, `err:${status}\n`.repeat(iterations * 2));
      assert.equal(result.exitCode, 0);
    });
  }

  test(`ordinary substitution ${action} stays successful`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`
      set -E
      trap 'echo unexpected >&2; ${action}' ERR
      for i in 1 2; do
        value=$(echo before; ${action}; echo after)
        echo "$?:$value"
      done
      echo finished
    `);
    assert.equal(result.stdout, "0:before\n0:before\nfinished\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
