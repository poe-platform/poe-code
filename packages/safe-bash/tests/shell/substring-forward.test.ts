import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const prefix of ["abc", "é🙂Z"]) for (const size of [16, 1024, 16384]) {
  test(`forward substring visits only its prefix: ${prefix}, suffix=${size}`, async context => {
    const value = prefix + "x".repeat(size);
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    let armed = false;
    const visits: number[] = [];
    let observed: readonly string[] | undefined;
    shell.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
    shell.register({ name: "observe", execute(command) { armed = false; observed = command.args; return { exitCode: 0 }; } });
    for (const method of ["charCodeAt", "codePointAt"] as const) {
      const original = String.prototype[method];
      context.mock.method(String.prototype, method, function(this: string, offset: number) {
        if (armed && String(this) === value) visits.push(offset);
        return original.call(this, offset);
      });
    }
    const result = await shell.exec('arm; observe "${VALUE:1:1}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(observed, [prefix === "abc" ? "b" : "🙂"]);
    assert.deepEqual(visits, [0, 1]);
  });
}

for (const [expression, expected, counter] of [
  ["${VALUE:i++:++i}", "é🙂", "2"],
  ["${VALUE:3:++i}", "", "1"],
  ["${VALUE:4:++i}", "", "0"],
  ["${VALUE:4:1/0}", "", "0"],
  ["${VALUE:9007199254740993:++i}", "", "0"],
  ["${VALUE:1:0}", "", "0"],
  ["${VALUE:1:9007199254740993}", "🙂Z", "0"],
  ["${VALUE:1}", "🙂Z", "0"],
  ["${VALUE:1:-1}", "🙂", "0"],
  ["${VALUE: -2:1}", "🙂", "0"],
  ["${VALUE: -4:++i}", "", "0"],
] as const) test(`forward substring bounds and evaluation: ${expression}`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "é🙂Z", LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec(`i=0; observe "${expression}" "$i"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, [expected, counter]);
});

for (const value of ["x".repeat(12289), "界".repeat(4097), "🙂".repeat(3073)]) {
  test(`forward substring enforces the whole input byte limit: ${value.length} code units`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec(': "${VALUE:0:1}"', { limits: { maxExpansionBytes: 12288 } }),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  });
}

test("forward substring accepts exact byte limits even when its upper bound is larger", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "界".repeat(4096), LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec('observe "${VALUE:0:1}"', { limits: { maxExpansionBytes: 12288 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, ["界"]);
});
