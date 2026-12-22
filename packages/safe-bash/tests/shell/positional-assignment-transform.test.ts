import assert from "node:assert/strict";
import test from "node:test";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash output. Keep reference processes out of the test suite.
for (const parameter of ["*", "@"]) {
  for (const assignment of ['saved="EXPANSION"', 'saved=EXPANSION', 'declare saved="EXPANSION"']) {
    test(`positional @A restores arguments: ${parameter}, ${assignment}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C" } });
      context.after(() => shell.dispose());
      const save = assignment.replace("EXPANSION", `\${${parameter}@A}`);
      const result = await shell.exec(`set -- alpha "two words" ""; ${save}; set -- stale; eval "$saved"; args "$saved" "$#" "$@"`);
      assert.deepEqual([result.exitCode, result.stderr, JSON.parse(result.stdout)],
        [0, "", ["set -- 'alpha' 'two words' ''", "3", "alpha", "two words", ""]]);
    });
  }

  for (const [source, saved, restored] of [
    ['set -- dropped alpha "two words" ""; shift', "set -- 'alpha' 'two words' ''", ["3", "alpha", "two words", ""]],
    ['set -- ""', "set -- ''", ["1", ""]],
    ['set --', "", ["1", "stale"]],
    [String.raw`set -- "it's" '$(say injected)' $'line\nbreak'`, "set -- 'it'\\''s' '$(say injected)' $'line\\nbreak'", ["3", "it's", "$(say injected)", "line\nbreak"]],
    ['set -- alpha "two words" ""; IFS=:', "set -- 'alpha':'two words':''", ["1", "alpha:two words:"]],
    ['set -- alpha "two words" ""; IFS=', parameter === "@" ? "set -- 'alpha' 'two words' ''" : "set -- 'alpha''two words'''", parameter === "@" ? ["3", "alpha", "two words", ""] : ["1", "alphatwo words"]],
  ] as const) {
    test(`positional @A quotes current values: ${parameter}, ${source}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C" } });
      context.after(() => shell.dispose());
      const result = await shell.exec(`${source}; saved="\${${parameter}@A}"; set -- stale; eval "$saved"; args "$saved" "$#" "$@"`);
      assert.deepEqual([result.exitCode, result.stderr, JSON.parse(result.stdout)], [0, "", [saved, ...restored]]);
    });
  }
}

test("positional @A charges the complete serialized command to the expansion limit", async context => {
  const { shell } = setup({ limits: { maxExpansionBytes: 32 } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec('set -- a a a a a a a; saved="${*@A}"'),
    (error: unknown) => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});
