import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Bash compound-body contract; say is the fixture command for echo.
for (const header of ["function f()", "function f", "f()"]) {
  for (const [body, output] of [
    ['( value=child; say "$value:$1"; exit 7 )', "child:arg\n7:parent\n"],
    ['{ say "$1"; return 7; }', "arg\n7:parent\n"],
    ['if true; then say "$1"; return 7; fi', "arg\n7:parent\n"],
    ['for item in "$1"; do say "$item"; done', "arg\n0:parent\n"],
    ['[[ "$1" == arg ]]', "0:parent\n"],
    ['(( 1 ))', "0:parent\n"],
  ]) {
    test(`${header} accepts ${body}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`value=parent; ${header} ${body}; f arg; say "$?:$value"`);
      assert.equal(result.stdout, output);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}

test("function keyword still rejects a simple command body", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("function f() printf bad; f");
  assert.equal(result.stdout, "");
  assert.equal(result.exitCode, 2);
});
