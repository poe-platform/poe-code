import assert from "node:assert/strict";
import test from "node:test";
import { recordedNative } from "../helpers/recorded-native.js";
import { setup } from "./helpers.js";

const cases: string[] = [];
for (const selector of ["@", "*"]) {
  for (const initialize of ["a=()", "declare -a a", "a=(old); a=()", "a=(old); unset 'a[0]'"]) {
    for (const bounds of ["i++:1", "(a[7]=7,0):2", "1/0"]) {
      cases.push(`${initialize}; i=0; set -- "\${a[${selector}]: ${bounds}}"; say "i=$i;n=\${#a[@]};argc=$#"`);
    }
  }

  for (const initialize of ["unset a", "a=''", "a=abc", "a=('')", "a=(one two three)", "a=([2]=two [7]=seven)"]) {
    cases.push(`${initialize}; i=0; set -- "\${a[${selector}]: i++:1}"; say "i=$i;n=\${#a[@]};argc=$#"; for value; do say "<$value>"; done`);
  }
  for (const bounds of ["8:i++", " -9:1/0", " -1:1"]) {
    cases.push(`a=([2]=two [7]=seven); i=0; set -- "\${a[${selector}]:${bounds}}"; say "i=$i;argc=$#"; for value; do say "<$value>"; done`);
  }
  for (const initialize of ["set --", "set -- one two three"]) {
    cases.push(`${initialize}; i=1; set -- "\${${selector}:i++:1}"; say "i=$i;argc=$#"; for value; do say "<$value>"; done`);
  }

  for (const bounds of ["i++:1", "(a[7]=7,0):2", "1/0:1/0"]) {
    cases.push(`a=(outer); i=9; f() { local -a a=(); local i=0; set -- "\${a[${selector}]: ${bounds}}"; say "i=$i;n=\${#a[@]};argc=$#"; }; (f); f; say "outer=$i:\${a[*]}"`);
  }
}

for (const source of cases) test(`array slice bounds match Bash: ${source}`, async t => {
  const native = recordedNative(import.meta.url, 0, "/bin/bash", ["--noprofile", "--norc", "-c", `say() { printf '%s\\n' "$*"; }; ${source}`], {
    encoding: "utf8", env: { LC_ALL: "C.UTF-8", TZ: "UTC" },
  });
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.stderr, "");
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, limits: { maxExpansionBytes: 65536, maxExpansionFields: 1024 } });
  t.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, native.status, result.stderr);
  assert.equal(result.stderr, native.stderr);
  assert.equal(result.stdout, native.stdout);
});
