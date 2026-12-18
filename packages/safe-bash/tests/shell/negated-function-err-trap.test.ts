import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash behavior: negation alone does not suppress a function's
// inherited ERR trap unless errexit is enabled.
for (const [name, options, invocation, stdout, exitCode] of [
  ["errtrace alone", "-E", "! f", "rollback\n", 19],
  ["errexit and errtrace", "-eE", "! f", "publish\nfinished\n", 0],
  ["direct negation", "-E", "! false", "finished\n", 0],
  ["conditional function", "-E", "if f; then :; fi", "publish\nfinished\n", 0],
  ["conditional negated function", "-E", "if ! f; then :; fi", "publish\nfinished\n", 0],
  ["negated function before OR", "-E", "! f || :", "publish\nfinished\n", 0],
  ["without errtrace", "+E", "! f", "publish\nfinished\n", 0],
  ["nested function", "-E", "g() { f; }; ! g", "rollback\n", 19],
  ["negated group", "-E", "! { false; echo publish; }", "rollback\n", 19],
  ["negated group with errexit", "-eE", "! { false; echo publish; }", "publish\nfinished\n", 0],
  ["negated subshell", "-E", "! (false; echo publish)", "rollback\nfinished\n", 0],
  ["negated eval", "-E", "! eval 'false; echo publish'", "rollback\n", 19],
] as const) {
  test(`negated function ERR trap: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(
      `set ${options}; trap 'echo rollback; exit 19' ERR; f() { false; echo publish; }; ${invocation}; echo finished`,
      { stdin: "" },
    );

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", exitCode]);
  });
}

for (const [action, body, stdout, exitCode] of [
  ["echo rollback; exit 19", "false; echo publish", "rollback\n", 19],
  ["echo rollback", "false", "rollback\n", 0],
] as const) {
  test(`negated function at end of script: ${action}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(`set -E; trap '${action}' ERR; f() { ${body}; }; ! f`, { stdin: "" });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", exitCode]);
  });
}
