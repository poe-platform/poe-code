import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results with LC_ALL=C.
for (const declaration of ["declare", "local"] as const) {
  test(`${declaration} compound nameref failure stops publication under errexit`, async t => {
    const { shell, commands, fs } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const body = `${declaration} -n x=(new tail); echo bad > /published; echo published`;
    const result = await shell.exec(`set -e; ${declaration === "local" ? `f(){ ${body}; }; f` : body}`);

    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${declaration}: x: reference variable cannot be an array`), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), "old\n");
  });
}

for (const [source, stdout, diagnostic] of [
  ['x=original; declare -n x=(new tail); echo status:$?; declare -p x', 'status:1\ndeclare -a x=([0]="new" [1]="tail")\n', "declare"],
  ['x=original; f(){ local -n x=(new tail); echo status:$?; declare -p x; }; f; declare -p x', 'status:1\ndeclare -a x=([0]="new" [1]="tail")\ndeclare -- x="original"\n', "local"],
  ['declare -n x=(new tail) y=target; echo status:$?; declare -p y', 'status:1\ndeclare -n y="target"\n', "declare"],
  ['declare -n x=target; target=original; declare -n x=(new tail); echo status:$?; declare -p x target', 'status:0\ndeclare -n x="target"\ndeclare -a target=([0]="new" [1]="tail")\n', ""],
] as const) {
  test(`compound nameref declaration state: ${source}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);

    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, 0);
    if (diagnostic) assert.ok(result.stderr.includes(`${diagnostic}: x: reference variable cannot be an array`), result.stderr);
    else assert.equal(result.stderr, "");
  });
}
