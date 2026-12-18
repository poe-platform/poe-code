import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Shell-pattern escapes quote the next character; they are not regex escapes.
for (const [pattern, excluded, retained] of [
  ["\\a", "a", "\u0007"],
  ["\\t", "t", "\t"],
  ["\\n", "n", "\n"],
  ["\\d", "d", "5"],
  ["\\x61", "x61", "a"],
  ["\\141", "141", "a"],
  ["\\y", "y", "keep"],
  ["\\B*", "Btail", "-"],
  ["\\<a\\>", "<a>", "a"],
  ["[\\t]", "t", "\t"],
  ...Array.from("*?[]\\.^$+(){}|", literal => [`file\\${literal}`, `file${literal}`, "filex"] as const),
] as const) {
  for (const option of ["-x", "-X"]) {
    test(`${option} treats ${JSON.stringify(pattern)} as a shell literal`, async () => {
      for (const [name, exitCode] of [[excluded, 0], [retained, 1]] as const) {
        const result = await run("diff", ["-rq", option, option === "-X" ? "patterns" : pattern, "left", "right"], {
          files: { patterns: pattern + "\n", [`left/${name}`]: "old\n", [`right/${name}`]: "new\n" },
        });
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, exitCode, `filename ${JSON.stringify(name)}`);
        assert.equal(result.stdout === "", exitCode === 0);
      }
    });
  }
}

for (const option of ["-x", "-X"]) {
  test(`${option} folds escaped letters only with --ignore-file-name-case`, async () => {
    for (const flags of [[], ["--ignore-file-name-case"]]) {
      const result = await run("diff", ["-rq", ...flags, option, option === "-X" ? "patterns" : "\\a", "left", "right"], {
        files: { patterns: "\\a\n", "left/A": "old\n", "right/A": "new\n" },
      });
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, flags.length ? 0 : 1);
      assert.equal(result.stdout, flags.length ? "" : "Files left/A and right/A differ\n");
    }
  });
}
