import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

// Recorded GNU Bash behavior; all source files live in the memory filesystem.
for (const ending of ["", "; return 7"]) {
  const setup = `echo "trap 'trap - RETURN; return 8; echo handler-resumed' RETURN${ending}" >rjob; `;
  for (const [name, source, stdout, stderr, exitCode] of [
    ["enclosing function", "run(){ source ./rjob; echo publish; }; run", "", "", 8],
    ["enclosing source", "echo 'source ./rjob; echo publish' >outer; source ./outer", "", "", 8],
    ["top-level source", "source ./rjob", "handler-resumed\n", "return: can only `return' from a function or sourced script\n", ending ? 7 : 0],
    ["caller state restored", "run(){ local value=inner; source ./rjob source-argument; echo publish; }; value=outer; set -- caller; run function-argument; echo status=$?:$value:$1", "status=8:outer:caller\n", "", 0],
  ] as const) {
    test(`source RETURN handler: ${name}, ${ending ? "explicit return" : "EOF"}`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(setup + source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, stderr);
      assert.equal(result.exitCode, exitCode);
    });
  }
}

for (const invocation of [
  "run(){ source ./rjob; echo publish:$?; }; run",
  "echo 'source ./rjob; echo publish:$?' >outer; source ./outer",
]) {
  test(`ordinary source return stays within the file: ${invocation}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`echo 'return 8; echo unreachable' >rjob; ${invocation}`);
    assert.equal(result.stdout, "publish:8\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
