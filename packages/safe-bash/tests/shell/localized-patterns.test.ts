import assert from "node:assert/strict";
import { test } from "node:test";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// Recorded Bash 5.2/glibc conditional results, default globasciiranges.
for (const [locale, source, expected] of [
  ["en_US.UTF-8", 'for loc in en_US.UTF-8 sv_SE.UTF-8 de_DE.UTF-8; do LC_ALL=$loc; [[ ä =~ [a-z] ]]; say "$?"; done', "0\n1\n0\n"],
  ["C", '[[ a == [[.a.]] && e == [[=e=]] ]]; say "$?"', "0\n"],
  ["C.UTF-8", '[[ é == [[:alpha:]] && é =~ [[:alpha:]] ]]; say "$?"', "0\n"],
  ["en_US.UTF-8", '[[ é == @([[=e=]]|x) && É == [[=e=]] ]]; say "$?"', "0\n"],
  ["en_US.UTF-8", '[[ é == [a-z] ]]; say "$?"; [[ é =~ [a-z] ]]; say "$?"', "1\n0\n"],
  ["sv_SE.UTF-8", '[[ ä =~ [a-z] ]]; say "$?"', "1\n"],
  ["de_DE.UTF-8", '[[ ä =~ [a-z] ]]; say "$?"', "0\n"],
  ["en_US", '[[ b == [a-z] && b =~ [a-z] ]]; say "$?"', "0\n"],
  ["en_US.UTF-8", '[[ é =~ ^([[:alpha:]])$ ]]; say "$?:${BASH_REMATCH[0]}:${BASH_REMATCH[1]}"; [[ 1 =~ [[:alpha:]] ]]; say "$?:${#BASH_REMATCH[@]}"', "0:é:é\n1:0\n"],
  ["en_US.UTF-8", 'pat="[[:alpha:]]"; [[ é == "$pat" || é =~ "$pat" ]]; say "$?"', "1\n"],
  ["en_US.UTF-8", 'LC_ALL=C; [[ a == [[:alpha:]] && a =~ [[:alpha:]] ]]; say "$?"', "0\n"],
  ["en_US.UTF-8", 'unset LC_ALL; LANG=C; LC_CTYPE=C.UTF-8; LC_COLLATE=en_US.UTF-8; [[ é == [[:alpha:]] && é =~ [[=e=]] ]]; say "$?"', "0\n"],
] as const) test(`localized shell matching ${locale}: ${source}`, async context => {
  const { shell } = setup({ extensions: [arraysExtension()] });
  context.after(() => shell.dispose());
  const result = await shell.exec(`for iteration in 1 2; do ${source}; done`, { env: { LC_ALL: locale } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected.repeat(2), ""]);
});
