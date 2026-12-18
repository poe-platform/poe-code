import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
const cases = [
  ["ERR reset restores the caller", "trap 'echo rollback; exit 9' ERR; f(){ trap - ERR; true; }; f; trap -p ERR; false; echo publish", "trap -- 'echo rollback; exit 9' ERR\nrollback\n", 9],
  ["traced ERR reset persists", "set -E; trap 'echo rollback; exit 9' ERR; f(){ trap - ERR; true; }; f; trap -p ERR; false; echo publish", "publish\n", 0],
  ["ERR replacement persists", "trap 'echo outer' ERR; f(){ trap 'echo inner' ERR; }; f; false", "inner\n", 1],
  ["ERR replacement then reset restores the caller", "trap 'echo outer' ERR; f(){ trap 'echo inner' ERR; trap - ERR; }; f; false", "outer\n", 1],
  ["ignored ERR replacement persists", "trap 'echo outer' ERR; f(){ trap '' ERR; }; f; false", "", 1],
  ["ERR restoration uses tracing at entry", "trap 'echo outer' ERR; f(){ set -E; trap - ERR; }; f; false", "outer\n", 1],
  ["ERR inherited reset survives disabling tracing", "set -E; trap 'echo outer' ERR; f(){ set +E; trap - ERR; }; f; false", "", 1],
  ["nested ERR resets restore each caller", "trap 'echo outer' ERR; helper(){ trap - ERR; }; f(){ trap 'echo inner' ERR; helper; false; trap - ERR; }; f; false", "inner\nouter\n", 1],
  ["RETURN reset restores the caller", "cleanup=pending; helper(){ trap - RETURN; }; run(){ trap 'cleanup=done' RETURN; helper; }; run; echo \"$cleanup\"", "done\n", 0],
  ["traced RETURN reset persists", "set -T; cleanup=pending; helper(){ trap - RETURN; }; run(){ trap 'cleanup=done' RETURN; helper; }; run; echo \"$cleanup\"", "pending\n", 0],
  ["RETURN replacement persists", "cleanup=pending; helper(){ trap 'cleanup=inner' RETURN; }; run(){ trap 'cleanup=outer' RETURN; helper; }; run; echo \"$cleanup\"", "inner\n", 0],
  ["DEBUG reset restores the caller", "trap 'echo debug' DEBUG; f(){ trap - DEBUG; }; f; echo done", "debug\ndebug\ndone\n", 0],
  ["traced DEBUG reset persists", "set -T; trap 'echo debug' DEBUG; f(){ trap - DEBUG; }; f; echo done", "debug\ndebug\ndebug\ndone\n", 0],
  ["EXIT reset persists", "trap 'echo exit' EXIT; f(){ trap - EXIT; }; f; echo done", "done\n", 0],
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

test("restored ERR handler survives another exec in the session", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  const setup = await session.exec("trap 'echo rollback; exit 9' ERR; f(){ trap - ERR; }; f");
  assert.equal(setup.exitCode, 0);
  const result = await session.exec("false; echo publish");
  assert.equal(result.stdout, "rollback\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 9);
});
