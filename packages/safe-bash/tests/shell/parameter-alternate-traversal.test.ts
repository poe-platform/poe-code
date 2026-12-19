import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [operand, output] of [["${1:+x}", "x"], ["${1:+a${missing:-b}c}", "abc"]] as const) {
  for (const count of [64, 256]) {
    test(`selected operand traversal stays linear for ${count} copies of ${operand}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      let moved = 0;
      const splice = Array.prototype.splice;
      context.after(() => { Array.prototype.splice = splice; });
      Array.prototype.splice = function (this: unknown[], start: number, deleteCount: number, ...items: unknown[]) {
        if (items.some(item => typeof item === "object" && item !== null && "splitText" in item && item.splitText === true)) {
          moved += this.length - start - deleteCount;
        }
        return splice.call(this, start, deleteCount, ...items);
      };
      const result = await shell.exec(`set -- x; say "${operand.repeat(count)}"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${output.repeat(count)}\n`);
      assert.ok(moved <= count * 4, `${moved} sibling moves for ${count} selected operands`);
    });
  }
}

for (const [source, expected] of [
  ['set -- "a b" "" c; v=1; args pre${v:+${missing:-"$@"}}post', ["prea b", "", "cpost"]],
  ['a=("a b" "" c); v=1; args pre${v:+${missing:-"${a[@]}"}}post', ["prea b", "", "cpost"]],
  ['a=(); v=1; args ${v:+"${a[@]}"} "" pre${v:+"${a[@]}"}post', ["", "prepost"]],
  ['v=1; IFS=:; args pre${v:+a:${missing:-b:c}}post "${v:+a:${missing:-b:c}}"', ["prea", "b", "cpost", "a:b:c"]],
  ['v=1; args ${v:+""}${missing:-""} "${v:+}" ${v:+}', ["", ""]],
  ['v=1; args ${v+${missing-word}} ${missing-${v+word}} ${v:-${bad:?wrong}} ${missing+${bad:?wrong}}', ["word", "word", "1"]],
] as const) {
  test(`selected operands preserve field boundaries: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}

test("nested operands stay lazy and finish substitutions before following siblings", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('v=1; n=0; args "$(err first; say A)${v:+$((n+=1))${missing:-$(err second; say B)}${missing:+$(err wrong)}}${v:+$((n+=1))$(err third; say C)}$(err last; say D)" "$n" "${v:-${bad:?wrong}}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "first\nsecond\nthird\nlast\n");
  assert.deepEqual(JSON.parse(result.stdout), ["A1B2CD", "2", "1"]);
});
