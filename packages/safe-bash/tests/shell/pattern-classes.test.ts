import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { trapExtension } from "../../src/shell/extensions/trap/index.js";
import { setup } from "./helpers.js";

for (const extended of [false, true]) test(`character classes across shell consumers (extensions=${extended})`, async context => {
  const { shell, fs } = setup({ extensions: extended ? [trapExtension()] : [], env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/files");
  for (const name of ["A", "a", "Å", "é", "٥", "東", "1", "_"]) {
    await writeFuseFile(fs, `/files/${name}.txt`, new TextEncoder().encode(name));
  }
  // Recorded Bash 5.3 expectations, including the libc alpha/digit distinction.
  const result = await shell.exec(`v=東; p='[[:alpha:]]'
    [[ $v == $p ]]; say "conditional:$?"
    case $v in $p) say case:0;; *) say case:1;; esac
    say "trim:<\${v#$p}> replace:<\${v//$p/X}>"
    v=éÅ; say "\${v#[[:alpha:]]}|\${v##*[[:alpha:]]}|\${v%[[:alpha:]]}|\${v%%[[:alpha:]]*}"
    say "\${v/#[[:alpha:]]/X}|\${v/%[[:alpha:]]/X}|\${v^^[[:lower:]]}|\${v,,[[:upper:]]}"
    v=٥; say "\${v//[[:alpha:]]/X}|\${v//[[:digit:]]/X}"
    shopt -s extglob globstar
    p='@([[:alpha:]]|x)'; v=東; say "\${v#$p}|\${v//$p/X}"
    compgen -W 'é ٥ 1' -X '[[:alpha:]]'
    args /files/[[:alpha:]]*.txt
    args /files/**/[[:upper:]]*.txt
    GLOBIGNORE='/files/[[:alpha:]]*.txt'; args /files/*.txt`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
    'conditional:0\ncase:0\ntrim:<> replace:<X>\nÅ||é|\nXÅ|éX|ÉÅ|éå\nX|٥\n|X\n1\n'
      + '["/files/A.txt","/files/a.txt","/files/Å.txt","/files/é.txt","/files/٥.txt","/files/東.txt"]'
      + '["/files/A.txt","/files/Å.txt"]' + '["/files/1.txt","/files/_.txt"]', ""]);
  for (const name of ["A", "a", "Å", "é", "٥", "東", "1", "_"]) {
    assert.deepEqual(await readFuseFile(fs, `/files/${name}.txt`), new TextEncoder().encode(name));
  }
});

test("cached patterns follow live character locale and category precedence", async context => {
  const { shell, fs } = setup({ env: { LANG: "C.UTF-8", LC_COLLATE: "C" } });
  const session = shell.createSession();
  context.after(async () => { await session.dispose(); await shell.dispose(); });
  await writeFuseFile(fs, "/é.txt", new TextEncoder().encode("retained"));
  const script = `v=é; p='[[:alpha:]]'; [[ $v == $p ]]; say "$?";
    case $v in $p) say yes;; *) say no;; esac
    say "\${v#$p}|\${v//$p/X}"; args /[[:alpha:]]*.txt`;
  for (const [assignments, unicode] of [
    ["LC_ALL=; LC_CTYPE=", true], ["LC_CTYPE=C", false],
    ["LC_ALL=C.UTF-8", true], ["LC_ALL=POSIX; LC_CTYPE=C.UTF-8", false],
    ["LC_ALL=", true],
  ] as const) {
    assert.equal((await session.exec(assignments)).exitCode, 0);
    for (let round = 0; round < 2; round++) {
      const result = await session.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
        unicode ? '0\nyes\n|X\n["/é.txt"]' : '1\nno\né|é\n["/[[:alpha:]]*.txt"]', ""]);
    }
  }
});
