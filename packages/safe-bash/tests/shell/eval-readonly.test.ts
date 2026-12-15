import assert from "node:assert/strict";
import { test } from "node:test";
import { standardCommands } from "../../src/commands/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

// Recorded with GNU Bash 5.2, LC_ALL=C; no host shell runs in these tests.
for (const [name, source, stdout, exitCode] of [
  ["recovers after eval", 'x=old; readonly x; eval x=new; echo recovered', "recovered\n", 0],
  ["preserves status and readonly value", 'x=old; readonly x; eval x=new; echo "status=$? x=$x"; declare -p x', 'status=1 x=old\ndeclare -r x="old"\n', 0],
  ["discards the remaining eval input unit", 'x=old; readonly x; eval \'echo before; x=new; echo wrong\'; echo "status=$? x=$x"', "before\nstatus=1 x=old\n", 0],
  ["continues the next eval input unit", 'x=old; readonly x; eval \'x=new\necho inner\'; echo "status=$? x=$x"', "inner\nstatus=0 x=old\n", 0],
  ["recovers at the nested eval", 'x=old; readonly x; eval \'eval x=new; echo nested:$?\'; echo "status=$? x=$x"', "nested:1\nstatus=0 x=old\n", 0],
  ["respects errexit", 'set -e; x=old; readonly x; eval x=new; echo wrong', "", 1],
  ["stops later eval input units under errexit", 'set -e; x=old; readonly x; eval \'x=new\necho wrong\'; echo wrong', "", 1],
  ["allows an error handler under errexit", 'set -e; x=old; readonly x; eval x=new || echo "status=$? x=$x"', "status=1 x=old\n", 0],
  ["unwinds a function inside eval", 'x=old; readonly x; f(){ x=new; echo wrong; }; eval f; echo "status=$? x=$x"', "status=1 x=old\n", 0],
  ["keeps subshell assignment failures fatal", 'x=old; readonly x; (eval x=new; echo "status=$? x=$x")', "", 1],
  ["keeps direct assignment failures fatal", 'x=old; readonly x; eval :; x=new\necho wrong', "", 1],
  ["runs EXIT only when the caller finishes", 'trap \'echo exit:$x\' EXIT; x=old; readonly x; eval x=new; echo recovered', "recovered\nexit:old\n", 0],
] as const) {
  test(`readonly assignment in eval: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    assert.ok(result.stderr.endsWith("x: readonly variable\n"));
    assert.equal(result.stderr.split("readonly variable").length, 2);
  });
}

test("eval preserves explicit exit", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('eval "exit 7"; echo wrong');
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 7);
});
