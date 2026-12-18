import assert from "node:assert/strict";
import { test } from "node:test";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { parseShellUnit } from "../../src/shell/parser.js";
import { getOrParseEvalUnit } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { SourceLineIndex } from "../../src/shell/source-line-index.js";
import { setup } from "./helpers.js";

test("multiline eval parses its first unit once per invocation", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const body = `if ((0)); then ${": hello; ".repeat(350)}fi\n ((x+=1))`;
  const indexes = new Set<SourceLineIndex>();
  const lineAt = SourceLineIndex.prototype.lineAt;
  context.mock.method(SourceLineIndex.prototype, "lineAt", function (this: SourceLineIndex, position: number) {
    if (this.source === body) indexes.add(this);
    return lineAt.call(this, position);
  });
  const result = await shell.exec(`s='${body}'; for i in 1 2 3; do eval "$s"; done; say "$x"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "3\n");
  assert.equal(indexes.size, 3);
});

for (const [body, stdout] of [
  ["shopt -s expand_aliases; alias next='say expanded'\nnext", "expanded\n"],
  ["shopt -s extglob\nargs @(a|b)", '["@(a|b)"]'],
  ["\nsay after-empty", "after-empty\n"],
] as const) {
  test(`multiline eval applies syntax changes before reading its next unit: ${body}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    for (let run = 0; run < 2; run++) {
      const result = await shell.exec('eval "$body"', { env: { body } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  });
}

test("multiline eval reports later syntax errors after executing the first unit", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("eval 'say before\n)'");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "before\n");
  assert.ok(result.stderr.includes("shell: eval: line 2:"), result.stderr);
});

test("uncached eval preserves heredoc warnings without reparsing", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const body = "pass <<EOF\nbody\n";
  const indexes = new Set<SourceLineIndex>();
  const lineAt = SourceLineIndex.prototype.lineAt;
  context.mock.method(SourceLineIndex.prototype, "lineAt", function (this: SourceLineIndex, position: number) {
    if (this.source === body) indexes.add(this);
    return lineAt.call(this, position);
  });
  for (let run = 0; run < 2; run++) {
    const result = await shell.exec('eval "$body"', { env: { body } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "body\n");
    assert.equal(result.stderr.split("warning:").length - 1, 1, result.stderr);
    assert.ok(result.stderr.includes("here-document"), result.stderr);
  }
  assert.equal(indexes.size, 2);
});


test("the first eval unit carries its parsing charges into the remaining units", () => {
  const source = "if ((0)); then : skipped; fi\n: next";
  const reference = new ParseBudget();
  const index = new SourceLineIndex(source, reference);
  const first = parseShellUnit(source, 0, false, reference, index);
  const firstCharge = reference.admittedUnits;
  parseShellUnit(source, first.next, false, reference, index);
  for (const maximum of [reference.admittedUnits, reference.admittedUnits - 1]) {
    const budget = new ParseBudget(maximum);
    const unit = getOrParseEvalUnit(source, false, budget);
    assert.ok(unit);
    assert.ok(unit.lineIndex);
    assert.equal(unit.next, first.next);
    assert.equal(unit.unitsCharged, firstCharge);
    assert.equal(budget.admittedUnits, firstCharge);
    assert.equal(budget.snapshot(), maximum - firstCharge);
    const parseNext = () => parseShellUnit(source, unit.next, false, budget, unit.lineIndex);
    if (maximum === reference.admittedUnits) {
      assert.equal(parseNext().next, source.length);
      assert.equal(budget.admittedUnits, maximum);
      assert.equal(budget.snapshot(), 0);
    } else {
      assert.throws(parseNext, error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
    }
  }
});
