import assert from "node:assert/strict";
import test from "node:test";
import { parseShell, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const opening of ["$(", "<(", ">("]) {
  test(`${opening} nested line counting does not split substitution bodies`, () => {
    const body = "row\n".repeat(256);
    for (const depth of [1, 8, 24]) {
      const source = `false && say ${`${opening}say `.repeat(depth)}'${body}'${")".repeat(depth)}; say "$LINENO"`;
      const split = String.prototype.split;
      let entries = 0;
      String.prototype.split = function (separator, limit) {
        const result = Reflect.apply(split, this, [separator, limit]);
        if (separator === "\n" && this.length >= body.length) entries += result.length;
        return result;
      };
      try { parseShell(source); }
      finally { String.prototype.split = split; }
      assert.equal(entries, 0, `depth ${depth} allocated ${entries} newline split entries`);
    }
  });

  test(`${opening} preserves nested line numbers and diagnostic offsets`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    for (const prefix of ["", "\n\n"]) {
      const skipped = await shell.exec(`${prefix}false && say ${opening}say ${opening}say 'row\nrow\n')); say "$LINENO"`);
      assert.deepEqual([skipped.exitCode, skipped.stdout, skipped.stderr], [0, `${prefix.length + 3}\n`, ""]);
      const singleLine = await shell.exec(`${prefix}false && say ${opening}say ${opening}say row)); say "$LINENO"`);
      assert.deepEqual([singleLine.exitCode, singleLine.stdout, singleLine.stderr], [0, `${prefix.length + 1}\n`, ""]);
      const source = `${prefix}say ${opening}say ${opening}:\n:);\n;)`;
      assert.throws(() => parseShell(source), { offset: source.lastIndexOf(";"), exitCode: 127 });
    }
  });

  test(`${opening} keeps parse quotas inclusive for multiline nested substitutions`, () => {
    const source = `\n\nsay ${opening}\n\nsay ${opening}say 'row\nrow\n'\n\n))`;
    const budget = new ParseBudget();
    const expected = parseShellUnit(source, 2, false, budget);
    const command = expected.script.lists[0]!.pipelines[0]!.commands[0]!;
    assert.ok(command.kind === "simple");
    assert.equal(command.words[1]!.printedNewlines, 2);
    const units = budget.admittedUnits;
    assert.deepEqual(parseShellUnit(source, 2, false, new ParseBudget(units)), expected);
    assert.throws(() => parseShellUnit(source, 2, false, new ParseBudget(units - 1)),
      error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  });
}
