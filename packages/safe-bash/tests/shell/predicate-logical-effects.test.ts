import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { tryFastPredicate } from "../../src/shell/sync-extra-evaluators.js";
import { setup } from "./helpers.js";

// Recorded Bash results: test/[ evaluate every predicate in source order,
// even when its value cannot change the final result.
const cases = [
  ["true OR", "()", "x -o -v 'record[i++]'", "0,1,0\n"],
  ["false AND", "()", "'' -a -v 'record[i++]'", "1,1,0\n"],
  ["false OR missing", "()", "'' -o -v 'record[++i]'", "1,1,0\n"],
  ["false OR present", "(a b c)", "'' -o -v 'record[++i]'", "0,1,0\n"],
  ["true AND missing", "()", "x -a -v 'record[i+=2]'", "1,2,0\n"],
  ["true AND present", "(a b c)", "x -a -v 'record[i+=2]'", "0,2,0\n"],
  ["true OR present", "(a b c)", "x -o -v 'record[i++]'", "0,1,0\n"],
  ["false AND present", "(a b c)", "'' -a -v 'record[i++]'", "1,1,0\n"],
  ["AND ordering", "()", "-v 'record[i++]' -a -v 'record[j=i]'", "1,1,1\n"],
  ["OR ordering", "(a b c)", "-v 'record[i++]' -o -v 'record[j=i]'", "0,1,1\n"],
  ["nested groups", "()", "x -o \\( -v 'record[i++]' -a \\( -v 'record[j=i]' -o x \\) \\)", "0,1,1\n"],
  ["negated group", "()", "! \\( x -o ! -v 'record[i++]' \\)", "1,1,0\n"],
  ["AND precedence", "()", "x -o -v 'record[i++]' -a -v 'record[j=i]'", "0,1,1\n"],
  ["later OR group", "()", "'' -a -v 'record[i++]' -o ! -v 'record[j=i]'", "0,1,1\n"],
] as const;

for (const form of ["test", "["]) {
  for (const expanded of [false, true]) {
    for (const [label, array, expression, stdout] of cases) {
      test(`${form} logical effects: ${label}, expanded=${expanded}`, async context => {
        const { shell, commands, fs } = setup();
        context.after(async () => { await shell.dispose(); await fs.destroy(); });
        commands.register(createPrintfCommand());
        for (const command of predicateCommands()) commands.register(command);
        const operands = expression.replace(/'record\[([^']+)\]'/gu, (_match, selector: string) =>
          expanded ? `"$name[${selector}]"` : `'record[${selector}]'`);
        const predicate = `${form} ${operands}${form === "[" ? " ]" : ""}`;
        // Repeat in a loop to cover the optimized shell execution route too.
        const result = await shell.exec(`record=${array}; name=record; for iteration in 1 2; do
          i=0; j=0; ${predicate}; printf '%s,%s,%s\\n' "$?" "$i" "$j"; done`);
        assert.equal(result.stdout, stdout.repeat(2));
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
      });
    }
  }

  test(`${form} optimized predicates defer variable presence to the full evaluator`, () => {
    for (const args of [["x", "-o", "-v", "record[i++]"], ["", "-a", "-v", "record[i++]"]]) {
      assert.equal(tryFastPredicate(form, form === "[" ? [...args, "]"] : args), undefined);
    }
  });
}

for (const [predicate, stdout] of [
  ["[[ x || -v 'record[i++]' ]]", "0,0\n"],
  ["[[ '' && -v 'record[i++]' ]]", "1,0\n"],
  ["test x || test -v 'record[i++]'", "0,0\n"],
  ["test '' && test -v 'record[i++]'", "1,0\n"],
  ["[ x ] || [ -v 'record[i++]' ]", "0,0\n"],
  ["[ '' ] && [ -v 'record[i++]' ]", "1,0\n"],
] as const) {
  test(`shell short circuit retains skipped effects: ${predicate}`, async context => {
    const { shell, commands, fs } = setup();
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    for (const command of predicateCommands()) commands.register(command);
    const result = await shell.exec(`record=(); i=0; ${predicate}; printf '%s,%s\\n' "$?" "$i"`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
