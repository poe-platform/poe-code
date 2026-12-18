import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";
import { setup } from "./helpers.js";

for (const globstar of [false, true]) {
  test(`filename patterns count locale units and preserve names (globstar=${globstar})`, async context => {
    const { fs, shell } = setup();
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/é");
    for (const name of ["AB.csv", "é.csv", "🙂.csv"]) {
      await writeFuseFile(fs, `/é/${name}`, new Uint8Array());
    }
    const prefix = globstar ? "**/" : "é/";
    for (const [locale, pattern, names] of [
      ["C", "??.csv", ["AB.csv", "é.csv"]],
      ["C.UTF-8", "?.csv", ["é.csv", "🙂.csv"]],
      ["POSIX", "????.csv", ["🙂.csv"]],
      ["C", "é*.csv", ["é.csv"]],
      ["C", "@(??).csv", ["AB.csv", "é.csv"]],
      ["C.UTF-8", "@(É|?).csv", ["é.csv", "🙂.csv"]],
      ["C", "[é]?.csv", ["é.csv"]],
      ["C.UTF-8", "[é].csv", ["é.csv"]],
    ] as const) {
      const result = await shell.exec(`shopt -s globstar extglob; LC_ALL=${locale}; pattern='${prefix}${pattern}'; args $pattern`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.deepEqual(JSON.parse(result.stdout), names.map(name => `é/${name}`), `${locale}: ${pattern}`);
    }
    const ignored = await shell.exec(`LC_ALL=C; GLOBIGNORE='${prefix}??.csv'; args ${prefix}*.csv`);
    assert.deepEqual([ignored.exitCode, ignored.stdout, ignored.stderr], [0, '["é/🙂.csv"]', ""]);
  });
}

for (const extensions of [false, true]) {
  test(`case wildcard counts bytes in C and characters in UTF-8 (extensions=${extensions})`, async context => {
    const { shell } = setup({ extensions: extensions ? [trapExtension()] : [] });
    context.after(() => shell.dispose());
    const result = await shell.exec(`for loc in C C.UTF-8 POSIX; do LC_ALL=$loc; for i in 1 2; do
      case é in ?) say one;; ??) say two;; esac
      case é in é) say literal;; esac
      case é in [é]) say class;; *) say other;; esac
      shopt -s extglob; pat='@(??)'; case é in $pat) say two;; *) say one;; esac; shopt -u extglob
    done; done`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
      "two\nliteral\nother\ntwo\n".repeat(2) + "one\nliteral\nclass\none\n".repeat(2) + "two\nliteral\nother\ntwo\n".repeat(2), ""]);
  });
}

test("conditional and substitution patterns use the active character locale", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`v=é; for loc in C C.UTF-8 POSIX; do LC_ALL=$loc; for i in 1 2; do
    [[ $v == ? ]]; say "$?"; [[ $v == ?? ]]; say "$?"; say "${'${v//?/X}'}"
  done; done`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
    "1\n0\nXX\n".repeat(2) + "0\n1\nX\n".repeat(2) + "1\n0\nXX\n".repeat(2), ""]);
});

// LC_ALL takes precedence over LC_CTYPE, which takes precedence over LANG.
for (const [env, expected] of [
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "C.UTF-8" }, "two\n"],
  [{ LC_ALL: "", LC_CTYPE: "C", LANG: "C.UTF-8" }, "two\n"],
  [{ LC_ALL: "", LC_CTYPE: "", LANG: "POSIX" }, "two\n"],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C", LANG: "C" }, "one\n"],
  [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LANG: "C" }, "one\n"],
] as const) {
  test(`pattern character locale precedence ${JSON.stringify(env)}`, async context => {
    const { shell } = setup({ env });
    context.after(() => shell.dispose());
    const result = await shell.exec("case é in ?) say one;; ??) say two;; esac");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
  });
}
