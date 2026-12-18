import assert from "node:assert/strict";
import { test } from "node:test";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";
import { setup } from "./helpers.js";

for (const mode of ["sync", "trace", "extensions"] as const) {
  test(`long quoted case arms avoid pattern storage and escaping (${mode})`, async context => {
    const value = "*".repeat(8192);
    const { shell } = setup({ env: { VALUE: value }, extensions: mode === "extensions" ? [trapExtension()] : [] });
    context.after(() => shell.dispose());
    let escapes = 0;
    const includes = String.prototype.includes;
    context.mock.method(String.prototype, "includes", function(this: string, search: string, position?: number) {
      if (this === "\\*?[]-^()|+!@:" || this === "\\*?[]-^!:") escapes++;
      return includes.call(this, search, position);
    });
    const result = await shell.exec(`${mode === "trace" ? "set -x; " : ""}
      case z in "$VALUE") say bad;; *) say missed;; esac
      case "$VALUE" in "$VALUE") say matched;; *) say bad;; esac`, {
      limits: { maxExpansionBytes: 65536 },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "missed\nmatched\n");
    assert.equal(escapes, 0, "literal comparisons must not escape every quoted character");
  });

  test(`case literal and mixed pattern semantics (${mode})`, async context => {
    const { shell } = setup({ extensions: mode === "extensions" ? [trapExtension()] : [] });
    context.after(() => shell.dispose());
    const cases = [
      ["'*'", '"$p"', true],
      ["'x'", '"$p"', false],
      ["'[ab]'", "'[ab]'", true],
      ["'a'", "'[ab]'", false],
      ["''", '"$empty"', true],
      ["'x'", "''", false],
      ["''", "''", true],
      ["'*tail'", '"$p"*', true],
      ["'tail'", '"$p"*', false],
      ["'head*'", '*"$p"', true],
      ["'head'", '*"$p"', false],
      ["'x'", '$p', true],
      ["'*[ab]'", '"$p"\'[ab]\'', true],
      ["'\\'", "'\\'", true],
    ] as const;
    const result = await shell.exec(`${mode === "trace" ? "set -x; " : ""}p='*'; empty=; ` + cases.map(([subject, pattern]) =>
      `case ${subject} in ${pattern}) say yes;; *) say no;; esac`
    ).join("; "));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, cases.map(([, , matched]) => matched ? "yes\n" : "no\n").join(""));
  });
}

test("quoted case arms retain option, expansion, and fallthrough behavior", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    shopt -s nocasematch; case A in "a") say folded;; esac
    shopt -u nocasematch; shopt -s extglob
    p='@(a|b)'; case a in "$p") say bad;; $p) say extended;; esac
    case '*' in "$(say '*')") say substitution;; esac
    case '*' in '*') say first ;& "$(err bad)") say fallthrough ;;& '*') say retested;; esac
    for loc in C C.UTF-8; do LC_ALL=$loc; case é in "é") say unicode;; esac; done
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "folded\nextended\nsubstitution\nfirst\nfallthrough\nretested\nunicode\nunicode\n");
});
