import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: POSIX mode updates one:two;
// default mode and disabling POSIX mode reject the redirect and retain report.
for (const [mode, contents, ambiguous] of [
  ["set -o posix", "update\n", false],
  [":", "report\n", true],
  ["set -o posix; set +o posix", "report\n", true],
] as const) {
  test(`redirect filename preserves IFS according to mode: ${mode}`, async t => {
    const { shell, fs } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);
    await mkdirFusePath(fs, "/work");

    const result = await shell.exec(`${mode}; IFS=:; x=one:two; echo report > "$x"; echo update > $x; echo "$(<one:two)"`);

    assert.equal(result.stdout, contents);
    assert.equal(result.exitCode, 0);
    if (ambiguous) assert.ok(result.stderr.startsWith("shell: line 1: Ambiguous redirect\n"));
    else assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/one:two")), contents);
    await assert.rejects(statFusePath(fs, "/work/one"));
    await assert.rejects(statFusePath(fs, "/work/two"));
  });
}

// Recorded GNU Bash: POSIX redirects retain glob characters and still expand braces.
test("POSIX redirect keeps a literal glob filename", async t => {
  const { shell, fs } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; say report > file; x="f*"; say update > $x');

  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "report\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/f*")), "update\n");
});

test("POSIX redirect still rejects multiple brace-expanded filenames", async t => {
  const { shell, fs } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());

  const result = await shell.exec("set -o posix; say update > {one,two}");

  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("Ambiguous redirect"));
  assert.equal(result.exitCode, 1);
  for (const path of ["/one", "/two", "/{one,two}"]) await assert.rejects(statFusePath(fs, path));
});
