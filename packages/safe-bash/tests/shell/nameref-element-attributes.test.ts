import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommands } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. Element namerefs have no lowercase @a flags.
for (const [declaration, index, flags, value] of [
  ["a=(zero one)", "1", "a", "one"],
  ["declare -ai a=(10 20)", "1", "ai", "20"],
  ["declare -arxu a=(zero one)", "1", "arxu", "ONE"],
  ["declare -al a=(ZERO ONE)", "1", "al", "one"],
  ["declare -Ai a=([key]=20)", "key", "Ai", "20"],
  ["declare -Arxl a=([key]=ONE)", "key", "Arxl", "one"],
  ["a=(zero one)", "9", "a", ""],
  ["declare -A a=([key]=one)", "missing", "A", ""],
  ["declare -ai a", "1", "ai", ""],
  ["declare -Ai a=()", "key", "Ai", ""],
] as const) {
  for (const bounded of [false, true]) {
    test(`element nameref attributes: ${declaration}, index=${index}, bounded=${bounded}`, async context => {
      const { shell, commands } = setup({ env: { LC_ALL: "C" }, ...(bounded ? { limits: { maxExpansionBytes: 1024 * 1024 } } : {}) });
      for (const command of createPrintfCommands()) commands.register(command);
      context.after(() => shell.dispose());
      const observe = 'saved=${ref@a}; printf "<%s>\\n" "${ref@a}" "${chain@a}" "${a[' + index + ']@a}" "${whole@a}" "$saved" "${ref}" "${chain}" "${whole[' + index + ']}"; set -- ${ref@a}; printf "argc=%s\\n" "$#"';
      const result = await shell.exec(`${declaration}; declare -n ref='a[${index}]' chain=ref whole=a; ` +
        `${observe}; for i in 1 2; do ${observe}; done; check() { ${observe}; }; check; check`);
      const expected = ["", "", flags, flags, "", value, value, value].map(field => `<${field}>\n`).join("") + "argc=0\n";
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [expected.repeat(5), "", 0]);
    });
  }
}
