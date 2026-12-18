import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
for (const [name, source, exitCode] of [
  ["explicit exit", "f(){ trap 'echo cleanup; return 6; echo unreachable-trap' EXIT; exit 7; echo unreachable-function; }; f; echo unreachable-caller", 6],
  ["errexit", "f(){ trap 'echo cleanup; return 6; echo unreachable-trap' EXIT; set -e; false; echo unreachable-function; }; f; echo unreachable-caller", 6],
  ["successful return", "f(){ trap 'echo cleanup; return 0; echo unreachable-trap' EXIT; exit 7; echo unreachable-function; }; f; echo unreachable-caller", 0],
  ["implicit return status", "f(){ trap 'echo cleanup; return; echo unreachable-trap' EXIT; exit 7; echo unreachable-function; }; f; echo unreachable-caller", 7],
  ["nested function", "outer(){ inner(){ trap 'echo cleanup; return 6; echo unreachable-trap' EXIT; exit 7; }; inner; echo unreachable-outer; }; outer; echo unreachable-caller", 6],
] as const) {
  test(`EXIT action returns while a function is active: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, "cleanup\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, exitCode);
  });
}

for (const source of [
  "trap 'echo cleanup; return 6' EXIT; exit 7",
  "f(){ trap 'echo cleanup; return 6' EXIT; }; f; exit 7",
]) {
  test(`EXIT action diagnoses return without an active function or source: ${source}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, "cleanup\n");
    assert.equal(result.stderr, "return: can only `return' from a function or sourced script\n");
    assert.equal(result.exitCode, 7);
  });
}
