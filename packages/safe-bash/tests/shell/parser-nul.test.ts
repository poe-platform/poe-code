import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { SourceLineIndex } from "../../src/shell/source-line-index.js";
import { ShellSyntaxError } from "../../src/shell/types.js";

test("NUL search work grows linearly with commands and trailing comment size", () => {
  for (const count of [8, 64]) {
    for (const size of [128, 2048]) {
      const source = "#{\n" + ":\n".repeat(count) + "#" + "x".repeat(size) + "\necho done\n";
      const budget = new ParseBudget();
      const lines = new SourceLineIndex(source, budget);
      const indexOf = String.prototype.indexOf;
      let searched = 0;
      let commands = 0;
      String.prototype.indexOf = function (search, position = 0) {
        if (search === "\0") searched += this.length - position;
        return indexOf.call(this, search, position);
      };
      try {
        let position = 0;
        while (position < source.length) {
          const unit = parseShellUnit(source, position, false, budget, lines);
          assert.ok(unit.next > position);
          commands += unit.script.lists.length;
          position = unit.next;
        }
      } finally { String.prototype.indexOf = indexOf; }
      assert.equal(commands, count + 1);
      assert.ok(searched <= source.length, `${count} commands and ${size} comment characters searched ${searched} positions in ${source.length} characters`);
    }
  }
});

test("NUL errors retain absolute offsets and wait for the affected unit", () => {
  for (const suffix of ["\0", "echo a\0b\n", "# comment\0\n", "cat <<'END'\na\0b\nEND\n"]) {
    const prefix = "echo before\n";
    const source = prefix + suffix;
    const first = parseShellUnit(source);
    assert.equal(first.next, prefix.length);
    assert.equal(first.script.lists.length, 1);
    assert.throws(() => parseShellUnit(source, first.next), error => {
      assert.ok(error instanceof ShellSyntaxError);
      assert.equal(error.reason, "NUL bytes are not valid shell source");
      assert.equal(error.offset, source.indexOf("\0"));
      return true;
    });
  }
});
