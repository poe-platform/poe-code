import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const size of [1024, 8192]) for (const suffix of ["", "é🙂"]) {
  test(`literal prefix misses inspect a bounded prefix: ${size}, ${suffix}`, async context => {
    const payload = "a".repeat(size) + suffix;
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload } });
    context.after(() => shell.dispose());
    let armed = false;
    let visits = 0;
    let observed: readonly string[] | undefined;
    shell.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
    shell.register({ name: "disarm", execute() { armed = false; return { exitCode: 0 }; } });
    shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
    const charCodeAt = String.prototype.charCodeAt;
    context.mock.method(String.prototype, "charCodeAt", function(this: string, offset: number) {
      if (armed && String(this) === payload) visits++;
      return charCodeAt.call(this, offset);
    });
    const result = await shell.exec('arm; for i in 1 2 3; do x=${payload/#z/b}; done; disarm; observe "$x"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(observed, [payload]);
    assert.ok(visits <= 3, `inspected ${visits} units for three one-character prefix misses`);
  });
}

for (const [payload, source, expected] of [
  ["abc", 'x=${payload/#a/Z}; observe "$x"', ["Zbc"]],
  ["é🙂", 'x=${payload/#z/Z}; observe "$x"', ["é🙂"]],
  ["é🙂", 'x=${payload/#é/Z}; observe "$x"', ["Z🙂"]],
  ["abc", 'x=${payload/#?/Z}; observe "$x"', ["Zbc"]],
  ["abc", 'x=${payload/#a*/Z}; observe "$x"', ["Z"]],
  ["abc", 'x=${payload/#"?"/Z}; observe "$x"', ["abc"]],
  ["abc", 'shopt -s nocasematch; x=${payload/#A/Z}; observe "$x"', ["Zbc"]],
  ["a b", 'observe ${payload/#z/Z}', ["a", "b"]],
  ["a:b", 'IFS=:; observe ${payload/#z/Z}', ["a", "b"]],
  ["", 'x=${payload/#z/Z}; observe "$x"', [""]],
  ["", 'observe ${payload/#z/Z}', []],
  ["abc", 'x=before${payload/#z/Z}after; observe "$x"', ["beforeabcafter"]],
  ["abc", 'pattern=z; replacement=Z; x=${payload/#$pattern/$replacement}; observe "$x"', ["abc"]],
  ["abc", 'i=0; x=${payload/#z/$((++i))}; observe "$x" "$i"', ["abc", "1"]],
  ["abc", 'x=${payload/#z/${replacement:=Z}}; observe "$x" "$replacement"', ["abc", "Z"]],
] as const) test(`literal prefix replacement semantics: ${source}`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(observed, expected);
});

test("literal prefix misses still evaluate unset replacement operands", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload: "abc" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('set -u; x=${payload/#z/$missing}');
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("missing: unbound variable"), result.stderr);
});

for (const payload of ["a".repeat(1024), "é".repeat(512)]) {
  test(`literal prefix misses enforce exact byte limits: ${payload.length} units`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { payload } });
    context.after(() => shell.dispose());
    const result = await shell.exec(': "${payload/#z/b}"', { limits: { maxExpansionBytes: 1024 } });
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(shell.exec(': "${payload/#z/b}"', { limits: { maxExpansionBytes: 1023 } }),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  });
}
