import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShellInputUnit, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { SourceLineIndex } from "../../src/shell/source-line-index.js";
import { setup } from "./helpers.js";

for (const earlyNewline of [false, true]) {
  test(`command units bound full-source newline scans: early newline=${earlyNewline}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const source = "#{" + (earlyNewline ? "\n#" : "  ") + "a".repeat(1024) + "\n" + ":\n".repeat(32) + "say done";
    const includes = String.prototype.includes;
    let scans = 0;
    const mock = context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
      if (search === "\n" && String(this) === source) scans++;
      return includes.call(this, search, position);
    });
    const result = await shell.exec(source);
    mock.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "done\n");
    assert.equal(result.stderr, "");
    // One scan creates the shared index; one initializes its cached presence.
    assert.equal(scans, 2);
  });
}

test("appended input updates newline presence without rescanning the prefix", context => {
  const budget = new ParseBudget();
  const index = new SourceLineIndex(":", budget);
  const includes = String.prototype.includes;
  const scans: string[] = [];
  const mock = context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
    if (search === "\n") scans.push(String(this));
    return includes.call(this, search, position);
  });
  assert.equal(parseShellUnit(index.source, 0, false, budget, index).script.line, 1);
  index.append("; :");
  assert.equal(parseShellUnit(index.source, 0, false, budget, index).script.line, 1);
  index.append("\n:");
  let unit = parseShellUnit(index.source, 0, false, budget, index);
  unit = parseShellUnit(index.source, unit.next, false, budget, index);
  assert.equal(unit.script.line, 2);
  index.append("\n:");
  unit = parseShellUnit(index.source, unit.next, false, budget, index);
  unit = parseShellUnit(index.source, unit.next, false, budget, index);
  assert.equal(unit.script.line, 3);
  mock.mock.restore();
  assert.deepEqual(scans, [":", "; :", "\n:"]);
});

test("partial input retains lines when a later read introduces newlines", () => {
  const budget = new ParseBudget();
  const index = new SourceLineIndex("say 'one", budget);
  assert.equal(parseShellInputUnit(index.source, false, budget, index), undefined);
  index.append("\ntwo'\n");
  const unit = parseShellInputUnit(index.source, false, budget, index)!;
  assert.equal(unit.next, index.source.length);
  assert.deepEqual(unit.script, parseShellUnit(index.source, 0, false, budget, index).script);
});

test("a single-line nested source keeps its fast path and physical line offset", () => {
  const source = '# header\nsay $(value=$((1+2)))';
  const budget = new ParseBudget();
  const index = new SourceLineIndex(source, budget);
  const first = parseShellUnit(source, 0, false, budget, index);
  const unit = parseShellUnit(source, first.next, false, budget, index);
  const command = unit.script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.ok(command.kind === "simple");
  const substitution = command.words[1]!.parts[0]!;
  assert.ok(substitution.kind === "substitution");
  const nested = substitution.script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.ok(nested.kind === "simple");
  const assignment = nested.words[0]!;
  assert.equal(assignment.printedNewlines, 0);
  const arithmetic = assignment.parts[1]!;
  assert.ok(arithmetic.kind === "arithmetic");
  assert.equal(arithmetic.line, 2);
});
