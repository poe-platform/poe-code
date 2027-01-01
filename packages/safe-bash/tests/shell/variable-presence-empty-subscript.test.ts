import assert from "node:assert/strict";
import { test } from "node:test";
import { predicateCommands } from "../../src/commands/predicates.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21/5.3.15 results. Whitespace is not an empty selector.
const shapes = [
  ["empty indexed", "record=()", 1],
  ["populated indexed", "record=(value)", 0],
  ["empty associative", "declare -A record", 1],
  ["populated associative", "declare -A record=([' ']=space ['\t']=tab)", 0],
  ["scalar", "record=value", 0],
  ["absent", "unset record", 1],
] as const;

for (const form of ["test", "[", "[["]) {
  const closing = form === "[" ? " ]" : form === "[[" ? " ]]" : "";
  for (const [shape, initial, whitespaceStatus] of shapes) {
    for (const selector of ["", " ", "\t"]) {
      for (const expanded of [false, true]) {
        test(`${form} -v ${shape}, selector ${JSON.stringify(selector)}, ${expanded ? "expanded" : "literal"}`, async t => {
          const { shell, commands, fs } = setup();
          t.after(async () => { await shell.dispose(); await fs.destroy(); });
          for (const command of predicateCommands()) commands.register(command);
          const operand = expanded ? '"$operand"' : `'record[${selector}]'`;
          const result = await shell.exec(`${initial}; operand='record[${selector}]'; ${form} -v ${operand}${closing}; say "status=$?"; say after`);
          assert.equal(result.stdout, `status=${selector === "" ? 1 : whitespaceStatus}\nafter\n`);
          assert.equal(result.stderr, "");
          assert.equal(result.exitCode, 0);
        });
      }
    }
  }

  for (const caller of ["plain", "function", "group", "loop"]) {
    for (const selector of ["", "-5"]) {
      test(`${form} -v ${JSON.stringify(selector)} preserves ${caller} continuation`, async t => {
        const { shell, commands, fs } = setup();
        t.after(async () => { await shell.dispose(); await fs.destroy(); });
        for (const command of predicateCommands()) commands.register(command);
        const predicate = `${form} -v 'record[${selector}]'${closing}; say "status=$?"`;
        const invocation = caller === "function" ? `probe() { ${predicate}; say inside; }; probe`
          : caller === "group" ? `{ ${predicate}; say inside; }`
          : caller === "loop" ? `for iteration in 1; do ${predicate}; say inside; done`
          : predicate;
        for (const array of ["()", "(one two)"]) {
          const result = await shell.exec(`record=${array}; ${invocation}; say after`);
          assert.equal(result.stdout, `status=1\n${caller === "plain" ? "" : "inside\n"}after\n`);
          assert.equal(result.exitCode, 0);
          if (selector === "") assert.equal(result.stderr, "");
          else assert.match(result.stderr, /indexed array: (bad array subscript|index outside)/u);
          assert.doesNotMatch(result.stderr, /internal error/u);
        }
      });
    }
  }
}
