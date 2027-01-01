import assert from "node:assert/strict";
import test from "node:test";
import { printfCommand } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

const emit = "emit(){ printf 'n=%s\\n' \"$#\"; for item; do printf '<%s>\\n' \"$item\"; done; };";
const output = (fields: readonly string[]) => `n=${fields.length}\n${fields.map(field => `<${field}>\n`).join("")}`;

// Recorded GNU Bash 5.2.21 results with LC_ALL=C.UTF-8.
for (const [operator, converted] of [
  ["^", ["Ab", "CD"]],
  ["^^", ["AB", "CD"]],
  [",", ["ab", "cD"]],
  [",,", ["ab", "cd"]],
  ["@U", ["AB", "CD"]],
  ["@u", ["Ab", "CD"]],
  ["@L", ["ab", "cd"]],
] as const) {
  const star = `\${*${operator}}`;
  const at = `\${@${operator}}`;
  const affixed = [`pre${converted[0]}`, `${converted[1]}post`];

  for (const [source, expected] of [
    [`emit ${star}`, output(converted)],
    [`emit pre${star}post`, output(affixed)],
    [`convert(){ emit pre${star}post; emit "$@"; }; convert "$@"`, output(affixed) + output(["ab", "CD"])],
    [`emit "${star}"`, output([converted.join("")])],
    [`emit ${at}`, output(converted)],
    [`emit "${at}"`, output(converted)],
    [`value=${star}; emit "$value"`, output([converted.join("")])],
    [`IFS=:; emit ${star}`, output(converted)],
    [`IFS=' '; emit ${star}`, output(converted)],
  ] as const) {
    test(`positional case conversion: ${source}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      context.after(() => shell.dispose());
      shell.register(printfCommand);
      const result = await shell.exec(`${emit} set -f; set -- ab CD; IFS=; ${source}; emit "$@"`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [expected + output(["ab", "CD"]), "", 0]);
    });
  }

  for (const [argumentsSource, original, word, expected] of [
    ['"" ab "" CD ""', ["", "ab", "", "CD", ""], star, converted],
    ['"" ab "" CD ""', ["", "ab", "", "CD", ""], `pre${star}post`, ["pre", ...converted, "post"]],
    ['"" ""', ["", ""], star, []],
    ['"" ""', ["", ""], `pre${star}post`, ["pre", "post"]],
    ["", [], `pre${star}post`, ["prepost"]],
  ] as const) {
    test(`empty positional case conversion: set -- ${argumentsSource}; ${word}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      context.after(() => shell.dispose());
      shell.register(printfCommand);
      const result = await shell.exec(`${emit} set -f; set -- ${argumentsSource}; IFS=; emit ${word}; emit "$@"`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [output(expected) + output(original), "", 0]);
    });
  }
}

test("plain star and substitution retain empty-IFS boundaries", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  shell.register(printfCommand);
  const result = await shell.exec(`${emit} set -f; set -- ab CD; IFS=; emit \${*}; emit \${*//a/x}; emit "$@"`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [output(["ab", "CD"]) + output(["xb", "CD"]) + output(["ab", "CD"]), "", 0]);
});
