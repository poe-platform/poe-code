import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const suffix of ["Z", "🙂"]) for (const size of [1024, 131072]) {
  test(`negative substring visits only its suffix: ${suffix}, prefix=${size}`, async context => {
    const value = "é" + "a".repeat(size) + suffix;
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    let armed = false;
    let visits = 0;
    let observed: readonly string[] | undefined;
    shell.register({ name: "arm", execute() { armed = true; return { exitCode: 0 }; } });
    shell.register({ name: "observe", execute(command) { armed = false; observed = command.args; return { exitCode: 0 }; } });
    for (const method of ["charCodeAt", "codePointAt"] as const) {
      const original = String.prototype[method];
      context.mock.method(String.prototype, method, function(this: string, offset: number) {
        if (armed && String(this) === value) visits++;
        return original.call(this, offset);
      });
    }
    const result = await shell.exec('arm; observe "${VALUE: -1}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(observed, [suffix]);
    assert.ok(visits <= 2, `visited ${visits} code units for a one-character suffix`);
  });
}

for (const [value, expression, expected, counter] of [
  ["é🙂Z", "${VALUE: -1}", "Z", "0"],
  ["é🙂Z", "${VALUE: -2}", "🙂Z", "0"],
  ["é🙂Z", "${VALUE: -3}", "é🙂Z", "0"],
  ["é🙂Z", "${VALUE: -4}", "", "0"],
  ["é🙂Z", "${VALUE: -9007199254740993}", "", "0"],
  ["é🙂Z", "${VALUE: --i}", "Z", "-1"],
  ["é🙂Z", "${VALUE: (i-=4)}", "", "-4"],
  ["é🙂Z", "${VALUE: -2:++i}", "🙂", "1"],
  ["é🙂Z", "${VALUE: -4:++i}", "", "0"],
  ["", "${VALUE: --i}", "", "-1"],
  ["🙂", "${VALUE: -1}", "🙂", "0"],
] as const) test(`negative substring bounds and evaluation: ${JSON.stringify(value)}, ${expression}`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec(`i=0; observe "${expression}" "$i"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, [expected, counter]);
});

for (const value of ["x".repeat(12289), "界".repeat(4097), "🙂".repeat(3073)]) {
  test(`negative substring enforces the whole input byte limit: ${value.length} code units`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: value, LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec(': "${VALUE: -1}"', { limits: { maxExpansionBytes: 12288 } }),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  });
}

test("negative substring accepts an exact input byte limit", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "界".repeat(4096), LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  let observed: readonly string[] | undefined;
  shell.register({ name: "observe", execute(command) { observed = command.args; return { exitCode: 0 }; } });
  const result = await shell.exec('observe "${VALUE: -1}"', { limits: { maxExpansionBytes: 12288 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(observed, ["界"]);
});
