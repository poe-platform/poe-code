import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [initialize, parameter, offset] of [
  ["set -- a b", "@", "1"],
  ["set -- a b", "*", "1"],
  ["v=(a b)", "v[@]", "0"],
  ["v=(a b)", "v[*]", "0"],
] as const) {
  for (const [expression, diagnostic] of [
    ["2/limit", 'division by 0 (error token is "limit")'],
    ["1+", 'arithmetic syntax error: operand expected (error token is "+")'],
  ] as const) {
    for (const bound of ["offset", "length"]) {
      const slice = bound === "offset" ? `${expression}:1` : `${offset}:${expression}`;
      test(`${parameter} slice ${bound} arithmetic failure stops execution: ${expression}`, async t => {
        const { shell } = setup();
        t.after(() => shell.dispose());
        const expansion = "${" + parameter + ":" + slice + "}";
        const result = await shell.exec(`${initialize}; limit=0; say "${expansion}"; say published`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes(diagnostic), result.stderr);
        assert.equal(result.stderr.trimEnd().split("\n").length, 1);
      });
    }
  }
}

for (const [initialize, parameter, offset] of [
  ["set -- a b", "@", "1"],
  ["v=(a b)", "v[@]", "0"],
] as const) {
  test(`${parameter} slice failure stops only its subshell`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const expansion = "${" + parameter + ":" + offset + ":2/limit}";
    const result = await shell.exec(`${initialize}; limit=0; (say "${expansion}"; say published); say "subshell:$?"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "subshell:1\n");
    assert.ok(result.stderr.includes("division by 0"), result.stderr);
  });

  test(`${parameter} slice arithmetic accepts a valid zero`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const expansion = "${" + parameter + ":" + offset + ":limit-2}";
    const result = await shell.exec(`${initialize}; limit=2; args "${expansion}"; say published`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "[]published\n");
    assert.equal(result.stderr, "");
  });
}
