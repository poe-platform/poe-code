import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShell } from "../../src/shell/parser.js";
import { setup } from "./helpers.js";

test("function lookahead search work stays linear for ordinary commands", () => {
  for (const count of [64, 128]) {
    for (const character of ["x", "("]) {
      const source = "if false; then\n" + `: '${character}${"a".repeat(60)}'\n`.repeat(count) + "fi; echo ok";
      const includes = String.prototype.includes;
      const indexOf = String.prototype.indexOf;
      let searched = 0;
      String.prototype.includes = function (search, position = 0) {
        if (search === "(") {
          const match = indexOf.call(this, search, position);
          searched += (match < 0 ? this.length : match + 1) - position;
        }
        return includes.call(this, search, position);
      };
      let script;
      try { script = parseShell(source); }
      finally { String.prototype.includes = includes; }
      const branch = script.lists[0]!.pipelines[0]!.commands[0]!;
      assert.ok(branch.kind === "if");
      assert.equal(branch.branches[0]!.body.lists.length, count);
      assert.equal(script.lists.length, 2);
      assert.ok(searched <= source.length * 2, `${count} commands searched ${searched} positions in ${source.length} characters`);
    }
  }
});

test("function lookahead preserves continuations and bracketed assignments", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec([
    "f \\\n\t(\\\n) { say function; }",
    "values=(first second)",
    "values[1 + (1)]=third",
    'say "${values[@]}"',
    "f",
    "say '(literal)'",
  ].join("\n"));
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["first second third\nfunction\n(literal)\n", "", 0]);
});

test("function lookahead crosses alias buffers", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec([
    "shopt -s expand_aliases",
    "alias define='f' invoke='f' output='say '",
    "define () { say function; }",
    "invoke",
    "output invoke",
  ].join("\n"));
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["function\nf\n", "", 0]);
});
