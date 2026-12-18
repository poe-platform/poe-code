import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash behavior; reference commands are not run by these tests.
for (const control of ["break", "continue"]) {
  for (const [name, source, stdout, exitCode] of [
    ["failed producer prevents publication",
      `for i in 1; do { echo row; false; } | { read x; ${control}; }; done && echo published`, "", 1],
    ["retains the producer status and pipeline statuses",
      `for i in 1; do { echo row; exit 42; } | { read x; ${control}; }; done; echo "$?:${'${PIPESTATUS[*]}'}"`, "42:42 0\n", 0],
    ["successful producer stays successful",
      `for i in 1; do echo row | { read x; ${control}; }; done`, "", 0],
    ["disabled pipefail keeps the final stage status",
      `set +o pipefail; for i in 1; do { echo row; exit 42; } | { read x; ${control}; }; done`, "", 0],
    ["negation applies to the aggregate failure",
      `for i in 1; do ! { echo row; exit 42; } | { read x; ${control}; }; done`, "", 0],
    ["negation applies to aggregate success",
      `for i in 1; do ! echo row | { read x; ${control}; }; done`, "", 1],
    ["nested loops preserve the control level",
      `for outer in 1; do for inner in 1; do { echo row; exit 42; } | { read x; ${control} 2; }; echo unreachable; done; echo unreachable; done`, "", 42],
    ["rightmost failed stage supplies the status",
      `for i in 1; do { echo row; exit 42; } | { read x; echo "$x"; exit 33; } | { read x; ${control}; }; done`, "", 33],
  ] as const) {
    test(`lastpipe ${control}: ${name}`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(`shopt -s lastpipe; set -o pipefail; ${source}`);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, exitCode);
    });
  }
}

for (const status of [0, 7]) {
  test(`lastpipe preserves explicit function return ${status}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`shopt -s lastpipe; set -o pipefail; f() { { echo row; exit 42; } | { read x; return ${status}; }; echo unreachable; }; f`);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, status);
  });
}
