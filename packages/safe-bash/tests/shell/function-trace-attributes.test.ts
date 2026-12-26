import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import type { ShellSessionState } from "../../src/shell/types.js";

// Recorded GNU Bash 5.2/5.3 expectations; no host shell is needed at test time.
for (const [declaration, debug, returned] of [
  ["declare -ft f", "5:7\n", "R:f\n"],
  ["typeset -ft f", "5:7\n", "R:f\n"],
  ["declare -f -t f", "5:7\n", "R:f\n"],
  ["declare -Ft f", "5:7\n", "R:f\n"],
  ["declare -ft f g", "5:9\n", "R:f\nR:g\n"],
  ["declare -ft f; declare +t -f f", "2:4\n", ""],
  ["declare -ft f g; declare +t -f f", "2:6\n", "R:g\n"],
  [":", "2:4\n", ""],
  ["set -T", "5:9\n", "R:f\nR:g\n"],
] as const) {
  for (const [trap, source, stdout] of [
    ["DEBUG", `d=0; trap '((d++))' DEBUG; f; a=$d; g; b=$d; trap - DEBUG; echo "$a:$b"`, debug],
    ["RETURN", `trap 'echo "R:\${FUNCNAME[0]}"' RETURN; f; g; echo end`, `${returned}end\n`],
  ]) {
    test(`${declaration} selects functions for ${trap}`, async t => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());
      const result = await shell.exec(`f(){ :; :; }; g(){ :; }; ${declaration}; ${source}`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
    });
  }
}

for (const [name, source, stdout] of [
  ["untraced nested function", `f(){ g; }; g(){ :; }; declare -ft f; trap 'echo "R:\${FUNCNAME[0]}"' RETURN; f`, "R:f\n"],
  ["traced nested function", `f(){ g; }; g(){ :; }; declare -ft f g; trap 'echo "R:\${FUNCNAME[0]}"' RETURN; f`, "R:g\nR:f\n"],
  ["redefinition retains trace", "f(){ :; }; declare -ft f; f(){ echo new; }; trap 'echo R' RETURN; f", "new\nR\n"],
  ["unset clears trace", "f(){ :; }; declare -ft f; unset -f f; f(){ echo new; }; trap 'echo R' RETURN; f", "new\n"],
  ["subshell keeps trap inactive", "f(){ :; }; declare -ft f; trap 'echo R' RETURN; (f); f", "R\n"],
  ["substitution keeps trap inactive", "f(){ :; }; declare -ft f; trap 'echo R' RETURN; x=$(f); echo \"<$x>\"; f", "<>\nR\n"],
  ["subshell attribute changes are isolated", "f(){ :; }; g(){ :; }; declare -ft f; (declare +t -f f; declare -ft g); trap 'echo R' RETURN; f; g", "R\n"],
  ["return status", "f(){ return 7; }; declare -ft f; trap 'echo \"R:$?\"' RETURN; f; echo \"status:$?\"", "R:0\nstatus:7\n"],
  ["local variables remain visible", "x=outer; f(){ local x=inner; :; }; declare -ft f; trap 'echo \"R:$x\"' RETURN; f; echo \"x:$x\"", "R:inner\nx:outer\n"],
  ["readonly function can be traced", "f(){ :; }; readonly -f f; declare -ft f; trap 'echo R' RETURN; f", "R\n"],
  ["ERR is not implied", "set +E; f(){ false; echo body; }; declare -ft f; trap 'echo ERR' ERR; f", "body\n"],
  ["ERR still follows errtrace", "set -E; f(){ false; echo body; }; declare -ft f; trap 'echo ERR' ERR; f", "ERR\nbody\n"],
  ["global functrace stays disabled", "f(){ :; }; declare -ft f; [[ $- == *T* ]]; echo \"$?\"; shopt -o -q functrace; echo \"option:$?\"", "1\noption:1\n"],
  ["missing function", "declare -ft missing; echo \"status:$?\"", "status:1\n"],
  ["declaration inside a function", "f(){ :; }; mark(){ declare -ft f; }; mark; trap 'echo R' RETURN; f", "R\n"],
  ["attribute listing does not mark other functions", "f(){ :; }; g(){ :; }; declare -ft f; declare -ft >/dev/null; trap 'echo R' RETURN; f; g", "R\n"],
  ["attribute listing does not clear functions", "f(){ :; }; declare -ft f; declare +t -f >/dev/null; trap 'echo R' RETURN; f", "R\n"],
] as const) {
  test(`function trace attribute: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
  });
}

test("function trace attributes survive sessions and JSON without mutating earlier snapshots", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  let snapshot: ShellSessionState | undefined;
  const setup = await shell.exec("f(){ :; :; }; g(){ :; }; declare -ft f g", {
    onState(state) { snapshot = state; },
  });
  assert.deepEqual([setup.stdout, setup.stderr, setup.exitCode], ["", "", 0]);
  assert.ok(snapshot);
  const saved = JSON.stringify(snapshot);
  const source = `trap 'echo "R:\${FUNCNAME[0]}"' RETURN; f; g`;
  for (const state of [snapshot, JSON.parse(saved)]) {
    const session = shell.createSession(state);
    t.after(() => session.dispose());
    for (const [command, stdout] of [
      [source, "R:f\nR:g\n"],
      ["declare +t -f f", ""],
      [source, "R:g\n"],
      ["unset -f g; g(){ :; }; f(){ :; }; declare -ft f", ""],
      [source, "R:f\n"],
      ["d=0; trap '((d++))' DEBUG; f; a=$d; g; b=$d; trap - DEBUG; echo \"$a:$b\"", "4:6\n"],
    ] as const) {
      const result = await session.exec(command);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
      if (state !== snapshot) session.state = JSON.parse(JSON.stringify(session.state));
    }
    assert.equal(JSON.stringify(snapshot), saved);
    const fork = await shell.exec(source, { state });
    assert.deepEqual([fork.stdout, fork.stderr, fork.exitCode], ["R:f\nR:g\n", "", 0]);
  }
  const fresh = await shell.exec(`f(){ :; }; g(){ :; }; ${source}`);
  assert.deepEqual([fresh.stdout, fresh.stderr, fresh.exitCode], ["", "", 0]);
});

test("independent executions do not retain trace attributes", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  assert.equal((await shell.exec("f(){ :; }; declare -ft f")).exitCode, 0);
  const result = await shell.exec("f(){ :; }; trap 'echo R' RETURN; f");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
});
