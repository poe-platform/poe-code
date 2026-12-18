import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShell } from "../../src/shell/parser.js";

for (const count of [16, 64]) {
  for (const commentLength of [128, 4096]) {
    test(`newline searches stay bounded for ${count} quoted words and a ${commentLength}-character comment`, () => {
      for (const ending of ["\n", ""]) {
        const source = ": " + "'x' ".repeat(count) + "#" + "x".repeat(commentLength) + ending;
        const indexOf = String.prototype.indexOf;
        let scanned = 0;
        String.prototype.indexOf = function (search, position = 0) {
          const result = indexOf.call(this, search, position);
          if (search === "\n") {
            scanned += (result === -1 ? this.length : result + 1) - position;
          }
          return result;
        };
        let script;
        try { script = parseShell(source); }
        finally { String.prototype.indexOf = indexOf; }
        const command = script.lists[0]?.pipelines[0]?.commands[0];
        assert.ok(command?.kind === "simple");
        assert.equal(command.words.length, count + 1);
        assert.ok(command.words.every(word => word.printedNewlines === 0));
        assert.ok(scanned <= source.length * 4, `searched ${scanned} positions in ${source.length} source characters`);
      }
    });
  }
}

test("quoted words retain printed newline counts before a trailing comment", () => {
  const source = ': \'one\ntwo\' "three\nfour" "five\\\nsix" "$(\n: "$(\n: inner\n)"\n)" # later\n';
  const command = parseShell(source).lists[0]?.pipelines[0]?.commands[0];
  assert.ok(command?.kind === "simple");
  assert.deepEqual(command.words.map(word => word.printedNewlines), [0, 1, 1, 0, 0]);
  const outer = command.words[4]?.parts.find(part => part.kind === "substitution");
  assert.ok(outer?.kind === "substitution");
  assert.equal(outer.sourceLine, 5);
  const nested = outer.script.lists[0]?.pipelines[0]?.commands[0];
  assert.ok(nested?.kind === "simple");
  const inner = nested.words[1]?.parts.find(part => part.kind === "substitution");
  assert.ok(inner?.kind === "substitution");
  assert.equal(inner.sourceLine, 6);
});
