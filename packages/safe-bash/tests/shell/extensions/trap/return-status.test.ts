import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
const cases = [
  ["bare return after rollback", "f(){ trap 'trap - ERR; echo rollback; return' ERR; (exit 7); echo publish; }; f", "rollback\n", 7],
  ["bare return with option terminator", "f(){ trap 'trap - ERR; echo rollback; return --' ERR; (exit 7); echo publish; }; f", "rollback\n", 7],
  ["explicit failure", "f(){ trap 'trap - ERR; echo rollback; return 9' ERR; (exit 7); echo publish; }; f", "rollback\n", 9],
  ["explicit success", "f(){ trap 'trap - ERR; echo rollback; return 0' ERR; (exit 7); echo publish; }; f", "rollback\n", 0],
  ["nested function retains trap status", "helper(){ (exit 3); return; }; f(){ trap 'trap - ERR; helper; echo helper=$?; return' ERR; (exit 7); echo publish; }; f", "helper=7\n", 7],
  ["eval retains trap status", "f(){ trap 'trap - ERR; echo rollback; eval return' ERR; (exit 7); echo publish; }; f", "rollback\n", 7],
  ["explicit builtin dispatch", "f(){ trap 'trap - ERR; echo rollback; builtin return' ERR; (exit 7); echo publish; }; f", "rollback\n", 7],
  ["DEBUG uses latest status", "f(){ trap 'trap - DEBUG; echo log; return' DEBUG; echo publish; }; f", "log\n", 0],
  ["RETURN uses latest status", "f(){ trap 'trap - RETURN; echo log; return' RETURN; return 7; }; f", "log\n", 0],
  ["nested DEBUG uses latest status", "f(){ trap 'trap - ERR; trap \"trap - DEBUG; echo debug; return\" DEBUG; echo unreachable' ERR; (exit 7); echo publish; }; f", "debug\n", 0],
  ["ordinary return after failure", "f(){ (exit 3); return; }; f", "", 3],
  ["ordinary return after logging", "f(){ (exit 3); echo logged; return; }; f", "logged\n", 0],
  ["trap context is restored after return", "f(){ trap 'trap - ERR; echo rollback; return' ERR; (exit 7); }; f; g(){ (exit 3); return; }; g", "rollback\n", 3],
] as const;

for (const [name, source, stdout, exitCode] of cases) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, exitCode);
  });
}
