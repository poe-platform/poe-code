import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const locale of ["C", "C.UTF-8"]) {
  for (const [description, left, right, equal] of [
    ["distinct invalid bytes", "$'A\\xffB'", "$'A\\xfeB'", false],
    ["identical invalid bytes", "$'A\\xffB'", "$'A\\xffB'", true],
    ["invalid byte and replacement character", "$'A\\xffB'", "'A�B'", false],
    ["quoted wildcard bytes", "$'A\\xff*?[B'", "$'A\\xff*?[B'", true],
    ["quoted wildcard stays literal", "$'A\\xffB'", "$'A\\xff*'", false],
    ["UTF-8 bytes and text", "$'\\xc3\\xa9'", "'é'", true],
  ] as const) {
    test(`quoted conditional ${description} (${locale})`, async context => {
      const { shell } = setup({ env: { LC_ALL: locale } });
      context.after(() => shell.dispose());
      const result = await shell.exec(`v=${left}; w=${right};
        for i in 1 2; do
          [[ $v == "$w" ]]; same=$?;
          [[ "$v" = "$w" ]]; alias=$?;
          [[ $v != "$w" ]]; different=$?;
          say "$same:$alias:$different";
        done`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, (equal ? "0:0:1\n" : "1:1:0\n").repeat(2));
    });
  }
}

test("quoted conditional retains bytes across word fragments and direct literals", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec(String.raw`v=$'\xff'; w=$'\xfe';
    [[ "A$v" == "A$w" ]]; say "$?";
    [[ $'A\xff' != $'A\xfe' ]]; say "$?";
    [[ "A$v" == $'A\xff' ]]; say "$?"`);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1\n0\n0\n");
});

test("quoted conditionals preserve case-insensitive matching and tracing", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('shopt -s nocasematch; [[ A == "a" ]]; say "$?"; shopt -u nocasematch; set -x; [[ "a*b" == "a*b" ]]');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0\n");
  assert.equal(result.stderr, "+ [[ a*b == \\a\\*\\b ]]\n");
});
