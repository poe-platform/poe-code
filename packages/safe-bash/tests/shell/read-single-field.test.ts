import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { ShellInput } from "../../src/shell/input.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const length of [512, 4096, 65535]) {
  test(`raw single-field read bounds interior separator probes at ${length} bytes`, async context => {
    const budget = new Budget(defaultLimits);
    const middle = "a".repeat(length);
    const input = new ShellInput(toByteSource(` \t${middle}\t \n`), budget);
    try {
      const record = await input.line(true);
      try {
        const has = Set.prototype.has;
        let probes = 0;
        const mock = context.mock.method(Set.prototype, "has", function (this: Set<unknown>, value: unknown) {
          if (value === 257 + 97) probes++;
          return has.call(this, value);
        });
        const fields = await record.fields(" \t\n", 1);
        mock.mock.restore();
        assert.deepEqual(fields, [{ start: 2, end: length + 2, value: middle }]);
        context.diagnostic(`${length} interior bytes: ${probes} separator probes`);
        assert.ok(probes <= 2, `expected bounded interior probes, received ${probes}`);
      } finally { await record.release(); }
    } finally { await input.close(); budget.close(); budget.values.close(); }
  });
}

for (const length of [0, 8, 1024]) {
  const word = "a".repeat(length);
  for (const { name, stdin, script = 'read -r x; args "$?" "$x"', expected } of [
    { name: "empty or unpadded record", stdin: `${word}\n`, expected: ["0", word] },
    { name: "whitespace-only record", stdin: `${" \t".repeat(length)}\n`, expected: ["0", ""] },
    { name: "edges and interior whitespace", stdin: ` \t${word} one \t two ${word}\t \n`, expected: ["0", `${word} one \t two ${word}`.trim()] },
    { name: "non-IFS whitespace and raw backslash", stdin: ` \t\v${word}\\\f\r\t \n`, expected: ["0", `\v${word}\\\f\r`] },
    { name: "unterminated record", stdin: word, expected: ["1", word] },
    { name: "multiple destinations", stdin: ` \tfirst \t ${word} last\t \n`, script: 'read -r x y; args "$?" "$x" "$y"', expected: ["0", "first", `${word} last`.trim()] },
    { name: "non-whitespace separator", stdin: `:${word}:\n`, script: 'IFS=: read -r x; args "$?" "$x"', expected: ["0", `:${word}:`] },
    { name: "escaped trailing whitespace", stdin: `${word}x\\ \n`, script: 'read x; args "$?" "$x"', expected: ["0", `${word}x `] },
    { name: "empty IFS", stdin: ` \t${word}\t \n`, script: 'IFS= read -r x; args "$?" "$x"', expected: ["0", ` \t${word}\t `] },
  ]) {
    test(`single-field read preserves ${name} with ${length} payload bytes`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(script, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    });
  }
}

test("single-field trimming preserves embedded newlines with a custom record delimiter", async () => {
  const budget = new Budget(defaultLimits);
  const input = new ShellInput(toByteSource(" \n\tfirst\nsecond\t\n ;"), budget);
  try {
    const record = await input.line(true, { delimiter: 59 });
    try {
      assert.deepEqual(await record.fields(" \t\n", 1), [{ start: 3, end: 15, value: "first\nsecond" }]);
    } finally { await record.release(); }
  } finally { await input.close(); budget.close(); budget.values.close(); }
});

for (const edge of ["leading", "trailing"]) {
  test(`releasing a record interrupts long ${edge} whitespace trimming`, async () => {
    const budget = new Budget(defaultLimits);
    const padding = " \t".repeat(2048);
    const input = new ShellInput(toByteSource(`${edge === "leading" ? padding + "a" : "a" + padding}\n`), budget);
    try {
      const record = await input.line(true);
      const fields = record.fields(" \t\n", 1);
      const closing = record.release();
      await assert.rejects(fields, /closed/);
      await closing;
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
    } finally { await input.close(); budget.close(); budget.values.close(); }
  });
}
