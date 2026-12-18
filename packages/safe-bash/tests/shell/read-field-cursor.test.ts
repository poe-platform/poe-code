import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { shellValueText } from "../../src/contracts/value.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const ifs of [" \t\n", ""]) {
  for (const word of ["filename", "é🎈"]) {
    test(`read field lookup stays linear for escaped ${word} with IFS=${JSON.stringify(ifs)}`, async context => {
      const floor = Math.floor;
      let searches = 0;
      context.mock.method(Math, "floor", (value: number) => { searches++; return floor(value); });
      for (const count of [256, 2048]) {
        const budget = new Budget(defaultLimits);
        const input = new ShellInput(toByteSource(`${`${word}\\ `.repeat(count)}\n`), budget);
        try {
          const record = await input.line(false);
          try {
            searches = 0;
            const fields = await record.fields(ifs, 1);
            const calls = searches;
            assert.deepEqual(fields.map(field => shellValueText(field.value)), [`${word} `.repeat(count)]);
            context.diagnostic(`${count} escapes: ${calls} search midpoint calculations`);
            assert.ok(calls <= record.value.length * 2, `superlinear escape lookup: ${calls} searches for ${record.value.length} characters`);
          } finally { await record.release(); }
        } finally { await input.close(); budget.close(); budget.values.close(); }
      }
    });
  }
}

for (const { name, stdin, script, expected } of [
  { name: "repeated escaped whitespace probes", stdin: " \\ a\\  b\\ \t\n", script: 'read x y; args "$x" "$y"', expected: [" a ", "b "] },
  { name: "UTF-8 multi-field remainder", stdin: ` lead\\ word ${"é\\🎈".repeat(64)} tail\\  \n`, script: 'read x y; args "$x" "$y"', expected: ["lead word", `${"é🎈".repeat(64)} tail`] },
  { name: "escaped UTF-8 separators", stdin: "\\🎈a🎈\\🎈b🎈c\n", script: 'IFS=🎈 read x y; args "$x" "$y"', expected: ["🎈a", "🎈b🎈c"] },
  { name: "empty IFS preserves whitespace", stdin: " \\ é🎈\\ \t\n", script: 'IFS= read x y; args "$x" "$y"', expected: ["  é🎈 \t", ""] },
  { name: "empty IFS and empty array", stdin: "\n", script: 'IFS= read -a rows; args "${rows[@]}"', expected: [] },
]) {
  test(`read field cursor preserves ${name}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(script, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}

test("read fields can be split repeatedly and concurrently with independent cursors", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource(`${"x\\ y ".repeat(512)}\n`), budget);
  try {
    const record = await input.line(false);
    try {
      for (let pass = 0; pass < 2; pass++) {
        const [split, unsplit, none] = await Promise.all([record.fields(" "), record.fields(""), record.fields("", 0)]);
        assert.deepEqual(split.map(field => shellValueText(field.value)), Array(512).fill("x y"));
        assert.deepEqual(unsplit.map(field => shellValueText(field.value)), ["x y ".repeat(512)]);
        assert.deepEqual(none, []);
      }
      await assert.rejects(record.fields("", -1), RangeError);
    } finally { await record.release(); }
  } finally { await input.close(); budget.close(); budget.values.close(); }
});
