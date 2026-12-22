import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior: inheritance is fixed for each invocation.
for (const [name, source, stdout, exitCode] of [
  ["ERR remains inherited after disabling errtrace", "set -E; trap 'echo rollback; exit 9' ERR; f(){ set +E; false; echo publish; }; f", "rollback\n", 9],
  ["ERR remains hidden after enabling errtrace", "set +E; trap 'echo rollback; exit 9' ERR; f(){ set -E; false; echo publish; }; f", "publish\n", 0],
  ["ERR inherited control", "set -E; trap 'echo rollback; exit 9' ERR; f(){ true; false; echo publish; }; f", "rollback\n", 9],
  ["ERR hidden control", "set +E; trap 'echo rollback; exit 9' ERR; f(){ true; false; echo publish; }; f", "publish\n", 0],
  ["nested ERR uses disabled tracing and restores its caller", "set -E; trap 'echo rollback' ERR; g(){ false; echo child; }; f(){ set +E; g; false; echo parent; }; f", "child\nrollback\nparent\n", 0],
  ["nested ERR cannot inherit a hidden action", "set +E; trap 'echo rollback' ERR; g(){ false; echo child; }; f(){ set -E; g; false; echo parent; }; f", "child\nparent\n", 0],
  ["later ERR invocation uses enabled tracing", "set +E; trap 'echo rollback' ERR; f(){ set -E; false; echo body; }; f; f", "body\nrollback\nbody\n", 0],
  ["later ERR invocation uses disabled tracing", "set -E; trap 'echo rollback' ERR; f(){ set +E; false; echo body; }; f; f", "rollback\nbody\nbody\n", 0],
  ["RETURN remains inherited after disabling functrace", "set -T; trap 'echo returned' RETURN; f(){ set +T; echo body; }; f", "body\nreturned\n", 0],
  ["RETURN remains hidden after enabling functrace", "set +T; trap 'echo returned' RETURN; f(){ set -T; echo body; }; f", "body\n", 0],
  ["RETURN inherited control", "set -T; trap 'echo returned' RETURN; f(){ true; echo body; }; f", "body\nreturned\n", 0],
  ["RETURN hidden control", "set +T; trap 'echo returned' RETURN; f(){ true; echo body; }; f", "body\n", 0],
  ["nested RETURN uses disabled tracing and restores its caller", "set -T; trap 'echo returned' RETURN; g(){ echo child; }; f(){ set +T; g; echo parent; }; f", "child\nparent\nreturned\n", 0],
  ["nested RETURN cannot inherit a hidden action", "set +T; trap 'echo returned' RETURN; g(){ echo child; }; f(){ set -T; g; echo parent; }; f", "child\nparent\n", 0],
  ["later RETURN invocation uses enabled tracing", "set +T; trap 'echo returned' RETURN; f(){ set -T; echo body; }; f; f", "body\nbody\nreturned\n", 0],
  ["later RETURN invocation uses disabled tracing", "set -T; trap 'echo returned' RETURN; f(){ set +T; echo body; }; f; f", "body\nreturned\nbody\n", 0],
] as const) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);

    const result = await shell.exec(source);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", exitCode]);
  });
}
