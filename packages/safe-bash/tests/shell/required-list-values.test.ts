import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21: :? rejects no members or one empty member; ? only rejects no members.
for (const [parameter, initialize, name] of [
  ["a[@]", 'a=("$@")', "a"],
  ["@", ":", "@"],
] as const) {
  for (const nounset of ["+u", "-u"]) {
    for (const [values, operator, expected] of [
      ["", ":?", undefined],
      ['""', ":?", undefined],
      ['""', "?", [""]],
      ["", "?", undefined],
      ['"" ""', ":?", ["", ""]],
      ['"" "two words"', ":?", ["", "two words"]],
    ] as const) {
      test(`required list values: ${parameter}${operator}, set ${nounset}, values=${values}`, async context => {
        const { shell } = setup({ env: { LC_ALL: "C" } });
        context.after(() => shell.dispose());
        const result = await shell.exec(`set ${nounset}; set -- ${values}; ${initialize}; args "\${${parameter}${operator}missing rows}"; say published`);
        assert.equal(result.exitCode, expected === undefined ? 127 : 0);
        assert.equal(result.stderr, expected === undefined ? `shell: line 1: ${name}: missing rows\n` : "");
        assert.equal(result.stdout, expected === undefined ? "" : `${JSON.stringify(expected)}published\n`);
      });
    }
  }
}
