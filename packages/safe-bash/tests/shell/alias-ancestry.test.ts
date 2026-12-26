import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";

function commands(source: string, aliases: ReadonlyMap<string, string>) {
  const { script } = parseShellUnit(source, 0, false, new ParseBudget(100000), undefined, undefined, false, undefined, aliases);
  return script.lists.flatMap(list => list.pipelines.flatMap(pipeline => pipeline.commands.map(command => {
    assert.equal(command.kind, "simple");
    if (command.kind !== "simple") throw new Error("Expected simple command");
    return command.words.map(word => word.parts.map(part => {
      assert.equal(part.kind, "text");
      return part.kind === "text" ? part.value : undefined;
    }).join(""));
  })));
}

test("alias token history does not copy the active chain for each token", () => {
  const original = Array.prototype.map;
  let copiedNames = 0;
  Array.prototype.map = function <U>(this: unknown[], callback: (value: unknown, index: number, array: unknown[]) => U, thisArg?: unknown) {
    const first = this[0];
    if (first && typeof first === "object" && "lexer" in first && "next" in first && "name" in first) copiedNames += this.length;
    return (original<U>).call(this, callback, thisArg);
  };
  try {
    for (const depth of [64, 128]) {
      const aliases = new Map(Array.from({ length: depth }, (_, index) => [
        `a${index}`, `${index === depth - 1 ? "echo" : `a${index + 1}`} x`,
      ]));
      copiedNames = 0;
      const result = commands("a0 ok; a0 ok; a0 ok", aliases);
      assert.deepEqual(result, Array.from({ length: 3 }, () => ["echo", ...Array<string>(depth).fill("x"), "ok"]));
      assert.ok(copiedNames <= depth * 12, `${depth} aliases copied ${copiedNames} names`);
    }
  } finally { Array.prototype.map = original; }
});

for (const [name, entries, source, expected] of [
  ["direct cycle", [["a", "a x"]], "a; a", [["a", "x"], ["a", "x"]]],
  ["indirect cycle", [["a", "b x"], ["b", "a y"]], "a; b", [["a", "y", "x"], ["b", "x", "y"]]],
  ["nested repetition", [["a", "b; b"], ["b", "echo ok"]], "a; a", Array.from({ length: 4 }, () => ["echo", "ok"])],
  ["trailing space after frames pop", [["a", "b "], ["b", "echo "], ["c", "expanded"]], "a c; a c", [["echo", "expanded"], ["echo", "expanded"]]],
  ["trailing space retains outer suppression", [["a", "b a"], ["b", "echo "]], "a; a", [["echo", "a"], ["echo", "a"]]],
  ["quoted words after frames pop", [["a", "b "], ["b", "echo\t"], ["c", "expanded"]], "a 'c' \"\" c; a c", [["echo", "c", "", "expanded"], ["echo", "expanded"]]],
  ["quoted word retains outer suppression", [["a", "b 'skip' a"], ["b", "echo "]], "a; a", [["echo", "skip", "a"], ["echo", "skip", "a"]]],
  ["quoted continuation stops at separator", [["a", "echo "], ["c", "expanded"]], "a 'skip'; echo c", [["echo", "skip"], ["echo", "c"]]],
  ["lookahead retains cyclic ancestry after frames pop", [["a", "a # ("], ["b", "a"]], "b ignored", [["a"]]],
  ["lookahead resumes the outer alias", [["a", "echo '(literal)'; b"], ["b", "echo"]], "a", [["echo", "(literal)"], ["echo"]]],
] as const) {
  test(`alias ancestry: ${name}`, () => {
    assert.deepEqual(commands(source, new Map(entries)), expected);
  });
}

test("unquoted process substitution consumes trailing-blank alias continuation", () => {
  const { script } = parseShellUnit("wrap <(:) word", 0, false, new ParseBudget(100000), undefined, undefined, false, undefined,
    new Map([["wrap", "echo "], ["word", "expanded"]]));
  const command = script.lists[0]!.pipelines[0]!.commands[0]!;
  assert.equal(command.kind, "simple");
  if (command.kind !== "simple") throw new Error("Expected simple command");
  assert.equal(command.words.at(-1)!.plain, "word");
});
