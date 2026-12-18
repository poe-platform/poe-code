import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

const separators = ' \t!"#$%&()*+,-./:;<=>?@[\\]^_`{|}~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

for (const length of [510, 512, 513]) {
  test(`read bounds separator work for ${length}-byte records`, async context => {
    const { shell } = setup({ env: { SEPARATORS: separators } });
    context.after(() => shell.dispose());
    const stdin = ("x".repeat(length) + "\n").repeat(2);
    const charCodeAt = String.prototype.charCodeAt;
    let comparisons = 0;
    String.prototype.charCodeAt = function (this: string, index: number): number {
      if (this === separators) comparisons++;
      return charCodeAt.call(this, index);
    };
    try {
      const result = await shell.exec('IFS=$SEPARATORS; for ((i=0;i<2;i++)); do read -r value || break; done; say "$i ${#value}"', { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `2 ${length}\n`);
    } finally {
      String.prototype.charCodeAt = charCodeAt;
    }
    context.diagnostic(`IFS character reads: ${comparisons}`);
    assert.ok(comparisons <= 8 * (stdin.length + separators.length), `separator work grows with record length times IFS length: ${comparisons}`);
  });

  for (const array of [false, true]) {
    test(`read preserves mixed separator fields for ${length}-byte records (array=${array})`, async context => {
      const { shell } = setup({ env: { SEPARATORS: separators } });
      context.after(() => shell.dispose());
      const prefix = " \t";
      const suffix = ": \t:tail: \t";
      const value = "x".repeat(length - prefix.length - suffix.length);
      const result = await shell.exec(`IFS=$SEPARATORS; read -r ${array ? '-a values; args "${values[@]}"' : 'first last; args "$first" "$last"'}`, {
        stdin: `${prefix}${value}${suffix}\n`,
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), array ? [value, "", "tail"] : [value, ":tail:"]);
    });
  }
}
