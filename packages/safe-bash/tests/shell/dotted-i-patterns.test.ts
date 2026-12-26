import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { printfCommands } from "../../src/commands/printf/index.js";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3/Linux libc expectations. C patterns operate on bytes;
// C.UTF-8 folds dotted capital I to i, but keeps dotless I distinct.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [subject, literal, matches] of [
    ["İ", "i", locale !== "C"], ["i", "İ", locale !== "C"],
    ["I", "i", true], ["ı", "i", false],
  ] as const) {
    for (const pattern of [literal, `${literal}*`, `[${literal}]`, `@(${literal}|x)`]) {
      test(`${locale} case-insensitive pattern ${pattern} / ${subject}`, async context => {
        const { shell } = setup({ env: { LC_ALL: locale } });
        context.after(() => shell.dispose());
        shell.use(printfCommands());
        const result = await shell.exec(`shopt -s nocasematch extglob; v='${subject}'; p='${pattern}';
          [[ $v == $p ]]; printf 'match:%s\\n' "$?"; printf '<%s>\\n' "\${v//$p/X}"`);
        const expected = `match:${matches ? 0 : 1}\n<${matches ? "X" : subject}>\n`;
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
        assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
      });
    }
  }
  for (const pattern of ["i*.txt", "[i]*.txt", "İ*.txt", "[İ]*.txt"]) {
    test(`${locale} nocaseglob ${pattern} preserves file bytes`, async context => {
      const { fs, shell } = setup({ env: { LC_ALL: locale } });
      context.after(() => shell.dispose());
      shell.use(printfCommands());
      const files = { "i.txt": "i", "İ.txt": "dotted", "I.txt": "capital", "ı.txt": "dotless", "x.txt": "control" };
      for (const [name, contents] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(contents));
      const result = await shell.exec(`shopt -s nocaseglob; printf '<%s>\\n' ${pattern}`);
      const expected = locale !== "C" ? "<I.txt>\n<i.txt>\n<İ.txt>\n"
        : pattern === "İ*.txt" ? "<İ.txt>\n"
        : pattern === "[İ]*.txt" ? "<İ.txt>\n<ı.txt>\n" : "<I.txt>\n<i.txt>\n";
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
      for (const [name, contents] of Object.entries(files)) {
        assert.deepEqual(await readFuseFile(fs, `/${name}`), new TextEncoder().encode(contents));
      }
    });
  }
}

for (const extensions of [false, true]) {
  test(`case arms and locale changes fold dotted I (extensions=${extensions})`, async context => {
    const { shell } = setup({ extensions: extensions ? [trapExtension()] : [] });
    context.after(() => shell.dispose());
    const result = await shell.exec(`shopt -s nocasematch extglob
      for locale in C C.UTF-8 POSIX C.utf8; do
        LC_ALL=$locale
        for subject in İ i ı; do
          for pattern in i İ '[i]' '[İ]' '@(i|x)' '@(İ|x)'; do
            case $subject in $pattern) say yes;; *) say no;; esac
          done
        done
      done`);
    const bytes = "no\nyes\nno\nno\nno\nyes\nyes\nno\nyes\nno\nyes\nno\n" + "no\n".repeat(6);
    const unicode = "yes\n".repeat(12) + "no\n".repeat(6);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, bytes + unicode + bytes + unicode, ""]);
  });
}
