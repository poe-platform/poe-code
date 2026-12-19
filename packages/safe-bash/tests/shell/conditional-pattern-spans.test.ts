import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShell } from "../../src/shell/parser.js";
import { setup } from "./helpers.js";

for (const operator of ["==", "!=", "=~"]) {
  test(`conditional ${operator} operator checks depend on boundaries, not literal length`, () => {
    for (const length of [8192, 262144, 1048576]) {
      for (const mixed of [false, true]) {
        const literal = "a".repeat(length);
        const pattern = mixed ? `${literal}"b"${literal}\${suffix}${literal}` : literal;
        const source = `true || [[ x ${operator} ${pattern}&& y == y|| z != z ]]; say ok`;
        const startsWith = String.prototype.startsWith;
        let checks = 0;
        String.prototype.startsWith = function (search, position) {
          if (this.length === source.length && (search === "&&" || search === "||")) checks++;
          return startsWith.call(this, search, position);
        };
        let script;
        try { script = parseShell(source); }
        finally { String.prototype.startsWith = startsWith; }
        assert.equal(script.lists.length, 2);
        assert.ok(checks <= (mixed ? 32 : 16), `${length} characters, mixed=${mixed}: ${checks} operator checks`);
      }
    }
  });
}

for (const [condition, status] of [
  ['[[ prefixmiddleend == pre"fix"${middle}end ]]', 0],
  ['[[ prefixmiddleend != pre"fix"${middle}end ]]', 1],
  ['[[ "prefix*end" == prefix\\*end ]]', 0],
  ['[[ prefixZend == prefix[[:upper:]]end ]]', 0],
  ['[[ prefixmiddleend == prefix@(other|+(middle))end ]]', 0],
  ['[[ "prefixa bend" == prefix@(a b|other)end ]]', 0],
  ['[[ prefixmiddleend == prefix$(say middle)end ]]', 0],
  ['[[ prefixmiddleend == prefix` say middle `end ]]', 0],
  ['[[ prefixmiddleend == prefix*end&& x == x|| y == z ]]', 0],
  ['[[ prefixmiddleend == prefix?end|| x == y ]]', 1],
  ['[[ prefixZend =~ ^prefix[[:upper:]]end$ ]]', 0],
  ['[[ "prefix)end" =~ ^prefix[()]end$ ]]', 0],
  ['[[ prefixmiddleend =~ ^prefix(middle|other)end$ ]]', 0],
  ['[[ "prefix.end" =~ ^prefix"."end$ ]]', 0],
  ['[[ prefixend =~ ^prefix[^x]end$ ]]', 1],
  ['[[ prefixmiddleend == prefix*end|| x == $(err unexpected) ]]', 0],
  ['[[ prefixmiddleend == wrong*&& x == $(err unexpected) ]]', 1],
  ['status 0 || [[ x == prefix$(err unexpected)*end ]]', 0],
] as const) {
  test(`conditional span boundaries: ${condition}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`middle=middle; ${condition}; say $?`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${status}\n`, "", 0]);
  });
}
