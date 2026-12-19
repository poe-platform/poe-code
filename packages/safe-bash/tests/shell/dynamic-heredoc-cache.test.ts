import assert from "node:assert/strict";
import { test } from "node:test";
import { captureShellSyntax, hereDocumentWords, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError, ShellSyntaxError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

function document(body: string) {
  return parseShellUnit(`pass <<END\n${body}\nEND\n`).script.lists[0]!.pipelines[0]!.commands[0]!.redirects[0]!.document!;
}

test("repeated dynamic heredocs parse nested fallbacks once and expand current values", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const body = '${i:-' + '${unused}'.repeat(400) + '}';
  const original = String.prototype.charCodeAt;
  let visits = 0;
  t.mock.method(String.prototype, "charCodeAt", function(this: string, index: number) {
    if (this.length === body.length + 1) visits++;
    return original.call(this, index);
  });
  const result = await shell.exec(`for i in a b c d; do pass <<END\n${body}\nEND\ndone`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a\nb\nc\nd\n", ""]);
  assert.ok(visits > 0 && visits < 800, `visited document syntax ${visits} times`);
});

test("cached heredocs evaluate a later fallback and repeated substitution effects", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('n=0; for i in first "" "" last; do read -r x <<END\n${i:-$((++n))}:$(say "$i"):$n\nEND\nsay "$x"; done; say "$n"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "first:first:0\n1::1\n2::2\nlast:last:2\n2\n", ""]);
});

for (const warning of [false, true]) {
  test(`repeated heredocs preserve lazy parse charges and warnings (warning=${warning})`, () => {
    const doc = document(warning ? '$value `pass <<INNER\nbody` $last' : '$value ${last:-$(say fallback)}');
    const budget = new ParseBudget();
    const warnings: string[] = ["existing"];
    const first = hereDocumentWords(doc, 4, false, warnings, budget);
    const steps = [];
    while (true) {
      const before = budget.admittedUnits;
      const next = first.next();
      steps.push({ next, units: budget.admittedUnits - before, warnings: warnings.splice(0) });
      if (next.done) break;
      // Expansion can also parse syntax between yields; do not charge it on reuse.
      budget.admit(37);
    }
    assert.equal(steps.some(step => step.warnings.some(message => message.includes("INNER"))), warning);
    const replayBudget = new ParseBudget();
    warnings.push("existing");
    const replay = hereDocumentWords(doc, 4, false, warnings, replayBudget);
    for (const step of steps) {
      const before = replayBudget.admittedUnits;
      const next = replay.next();
      if (warning) assert.deepEqual(next.value, step.next.value);
      else assert.equal(next.value, step.next.value);
      assert.equal(next.done, step.next.done);
      assert.equal(replayBudget.admittedUnits - before, step.units);
      assert.deepEqual(warnings.splice(0), step.warnings);
    }
    const total = steps.reduce((sum, step) => sum + step.units, 0);
    assert.throws(() => [...hereDocumentWords(doc, 4, false, [], new ParseBudget(total - 1))], ShellLimitError);
    const reason = new Error("cancel cached document");
    assert.throws(() => [...hereDocumentWords(doc, 4, false, [], new ParseBudget(Infinity, AbortSignal.abort(reason)))], error => error === reason);
  });
}

test("cached document context includes locale, line, syntax, extglob, source and depth limit", () => {
  const doc = document('${value:-$(say hello)}');
  const syntax = captureShellSyntax({});
  const parse = (line = 1, locale = false, extglob = false, declarations = syntax, depth = Infinity) =>
    [...hereDocumentWords(doc, line, locale, [], new ParseBudget(Infinity, undefined, undefined, depth), declarations, extglob)];
  const first = parse();
  assert.equal(parse()[0], first[0]);
  assert.notEqual(parse(2)[0], first[0]);
  const second = parse(2);
  assert.notEqual(parse(2, true)[0], second[0]);
  const bytes = parse(2, true);
  assert.notEqual(parse(2, true, true)[0], bytes[0]);
  const extended = parse(2, true, true);
  assert.notEqual(parse(2, true, true, captureShellSyntax({ specialParameters: [{ name: "!" }] }))[0], extended[0]);
  parse();
  assert.throws(() => parse(1, false, false, syntax, 0), ShellSyntaxError);
  doc.body = '$different\n';
  assert.notDeepEqual(parse(), first);
});

test("partial document iteration does not parse or warn about later syntax", () => {
  const doc = document('$value `pass <<INNER\nbody` ${bad!}');
  for (let invocation = 0; invocation < 2; invocation++) {
    const warnings: string[] = [];
    const iterator = hereDocumentWords(doc, 1, false, warnings);
    assert.equal(iterator.next().value?.parts[0]?.kind, "variable");
    assert.deepEqual(warnings, []);
    iterator.return(undefined);
  }
});

test("repeated documents skip later warnings after expansion failure", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('for i in present ""; do pass <<END\n${i:?missing} `pass <<INNER\nbody`\nEND\ndone');
  assert.equal(result.stdout, "present body\n");
  assert.equal(result.stderr.split("wanted \"INNER\"").length - 1, 1);
  assert.ok(result.stderr.includes("missing"));
  assert.notEqual(result.exitCode, 0);
});

test("parse limits preserve warnings emitted before failure inside a word", () => {
  const doc = document('`pass <<INNER\nbody`');
  const budget = new ParseBudget();
  Array.from(hereDocumentWords(doc, 1, false, [], budget));
  const trace = (input: typeof doc, limit: number) => {
    const warnings: string[] = [];
    const words = [];
    let failed = false;
    try {
      for (const word of hereDocumentWords(input, 1, false, warnings, new ParseBudget(limit))) words.push(word);
    } catch (error) {
      assert.ok(error instanceof ShellLimitError);
      failed = true;
    }
    return { words, warnings, failed };
  };
  for (let limit = 0; limit <= budget.admittedUnits; limit++) {
    assert.deepEqual(trace(doc, limit), trace({ ...doc }, limit), `parse allowance ${limit}`);
  }
});
