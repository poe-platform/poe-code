import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2.21: command status, a, b, i, and diagnostic fragment.
const cases = [
  ["a++ + 1 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ * 2 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ < 2 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ << 1 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ & 1 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ || 1 = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["a++ + 1 += b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["1 ? a=4 : b=9", "1:4:0:0", "attempted assignment to non-variable"],
  ["0 ? a=4 : b=9", "1:0:0:0", "attempted assignment to non-variable"],
  ["i++ ? a=4 : b=9", "1:0:0:1", "attempted assignment to non-variable"],
  ["1 ? a+=4 : b+=9", "1:4:0:0", "attempted assignment to non-variable"],
  ["1 || (a++ + 1 = b++)", "1:0:0:0", "attempted assignment to non-variable"],
  ["0 && (a++ + 1 = b++)", "1:0:0:0", "attempted assignment to non-variable"],
  ["1 ? 7 : (1 ? a=4 : b=9)", "1:0:0:0", "attempted assignment to non-variable"],
  ["0 ? (a++ = b++) : i++", "1:0:0:0", "attempted assignment to non-variable"],
  ["1 ? i++ : (a++ = b++)", "1:0:0:1", "attempted assignment to non-variable"],
  ["(a++ + 1) = b++", "1:1:0:0", "attempted assignment to non-variable"],
  ["(a) += b++", "1:0:0:0", "attempted assignment to non-variable"],
  ["i++, a++ + 1 = b++, i++", "1:1:0:1", "attempted assignment to non-variable"],
  ["a=9", "0:9:0:0", ""],
  ["1 ? (a=4) : (b=9)", "0:4:0:0", ""],
  ["0 ? (a=4) : (b=9)", "0:0:9:0", ""],
  ["1 || (a=4)", "0:0:0:0", ""],
  ["0 && (a=4)", "1:0:0:0", ""],
  ["a=4, 09", "1:4:0:0", "value too great for base"],
  ["i++, 1+", "1:0:0:1", "operand expected"],
  ["a=4, 1/0", "1:4:0:0", "division by 0"],
] as const;

for (const [expression, stdout, diagnostic] of cases) {
  for (const command of [`(( ${expression} ))`, `let '${expression}'`]) {
    test(`invalid arithmetic assignment effects: ${command}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      // Repeat the same expression to cover cached parsing without replaying writes.
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec(`a=0; b=0; i=0; ${command}; say "$?:$a:$b:$i"`);
        assert.equal(result.stdout, `${stdout}\n`);
        assert.equal(result.exitCode, 0);
        if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
        else assert.equal(result.stderr, "");
      }
    });
  }
}
