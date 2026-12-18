import assert from "node:assert/strict";
import { test } from "node:test";
import { expansionSpellings, parseShellInputUnit, parseShellUnit } from "../../src/shell/parser.js";
import type { Script } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { SourceLineIndex } from "../../src/shell/source-line-index.js";
import { setup } from "./helpers.js";

function words(script: Script) {
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  return command.words;
}

for (const leadingBrace of [false, true]) {
  test(`command units scan brace presence once: leading brace=${leadingBrace}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const source = "\n#" + (leadingBrace ? "{" : "x") + "x".repeat(1024) + "\n" + ":\n".repeat(32) + "say done\n";
    const includes = String.prototype.includes;
    let scans = 0;
    const mock = context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
      if (search === "{" && String(this) === source) scans++;
      return includes.call(this, search, position);
    });
    const result = await shell.exec("bash -c '" + source + "'");
    mock.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "done\n");
    assert.equal(scans, 1);
  });
}

test("appended source scans only new text and retains brace spelling", context => {
  const budget = new ParseBudget();
  const index = new SourceLineIndex('args "$value"\n', budget);
  const includes = String.prototype.includes;
  const scans: string[] = [];
  const mock = context.mock.method(String.prototype, "includes", function (this: string, search: string, position?: number) {
    if (search === "{") scans.push(String(this));
    return includes.call(this, search, position);
  });
  let unit = parseShellUnit(index.source, 0, false, budget, index);
  assert.equal(expansionSpellings.has(words(unit.script)[1]!.parts[0]!), false);
  const prefix = index.source;
  const plain = 'args "$other"\n';
  index.append(plain);
  unit = parseShellUnit(index.source, unit.next, false, budget, index);
  assert.equal(expansionSpellings.has(words(unit.script)[1]!.parts[0]!), false);
  const braced = 'args {Y..c..3}"$value"\n';
  index.append(braced);
  unit = parseShellUnit(index.source, unit.next, false, budget, index);
  for (const part of words(unit.script)[1]!.parts.slice(1)) assert.equal(expansionSpellings.has(part), true);
  index.append(plain);
  parseShellUnit(index.source, unit.next, false, budget, index);
  mock.mock.restore();
  assert.deepEqual(scans, [prefix, plain, braced]);
});

test("nested input keeps its own brace-free fast path", () => {
  const source = '# {\nargs $(args "$value")\n';
  const budget = new ParseBudget();
  const index = new SourceLineIndex(source, budget);
  const first = parseShellUnit(source, 0, false, budget, index);
  const script = parseShellUnit(source, first.next, false, budget, index).script;
  const part = words(script)[1]!.parts[0]!;
  assert.equal(part.kind, "substitution");
  if (part.kind !== "substitution") throw new Error("Expected substitution");
  const word = words(part.script)[1]!;
  assert.equal(word.printedNewlines, 0);
  assert.equal(expansionSpellings.has(word.parts[0]!), false);
});

test("partial input preserves spelling before a later read introduces braces", () => {
  const budget = new ParseBudget();
  const index = new SourceLineIndex('args "$value"', budget);
  assert.equal(parseShellInputUnit(index.source, false, budget, index), undefined);
  index.append('{a,b}\n');
  const unit = parseShellInputUnit(index.source, false, budget, index)!;
  const word = words(unit.script)[1]!;
  assert.ok(word.parts.some(part => expansionSpellings.has(part)));
});

test("single-line arithmetic and quoted variables retain their fast paths", () => {
  const source = 'value=$((1+2)); args "$value"';
  const budget = new ParseBudget();
  const script = parseShellUnit(source, 0, false, budget, new SourceLineIndex(source, budget)).script;
  assert.equal(words(script)[0]!.printedNewlines, 0);
  const command = script.lists[1]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  assert.equal(command.words[1]!.printedNewlines, 0);
  for (const part of command.words[1]!.parts) assert.equal(expansionSpellings.has(part), false);
});

test("alias input can introduce braces into a brace-free script", () => {
  const source = "expanded\n";
  const budget = new ParseBudget();
  const index = new SourceLineIndex(source, budget);
  const aliases = new Map([["expanded", 'args {Y..c..3}"$value"']]);
  const script = parseShellUnit(source, 0, false, budget, index, undefined, false, undefined, aliases).script;
  const parts = words(script)[1]!.parts;
  assert.equal(parts.length, 3);
  for (const part of parts.slice(1)) assert.equal(expansionSpellings.has(part), true);
});
