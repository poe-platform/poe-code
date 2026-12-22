import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const [reference, destination, increments] of [
  ["row[1]", "dest", 0],
  ["row", "dest[1]", 0],
  ["row[1]", "row[1]", 0],
  ["row[i++]", "dest", 1],
  ["row", "dest[i++]", 1],
] as const) {
  test(`printf -v recovers from a readonly destination: ${reference} via ${destination}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`declare -ar row=(old tail); i=0; declare -n dest='${reference}'; if printf -v '${destination}' %s new; then echo accepted; else echo "recovered:$?"; fi; echo "\${row[*]}:$i"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `recovered:1\nold tail:${increments}\n`);
    assert.equal(result.stderr, "printf: row: readonly variable\n");
  });
}

for (const output of ["", "-v buf "]) {
  for (const [reference, increments] of [["row[1]", 0], ["row[i++]", 1]] as const) {
    test(`printf ${output}%n finishes formatting after a readonly ${reference} refusal`, async context => {
      const { shell, commands } = setup({ env: { LC_ALL: "C" } });
      for (const command of basicCommands()) commands.register(command);
      context.after(() => shell.dispose());
      const result = await shell.exec(`declare -ar row=(old tail); i=0; declare -n dest='${reference}'; printf ${output}'abc%nDEF%n' dest count; echo "$? [$buf][\${row[*]}][$count][$i]"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${output ? "0 [abcDEF]" : "abcDEF0 []"}[old tail][6][${increments}]\n`);
      assert.equal(result.stderr, "printf: row: readonly variable\n");
    });
  }
}

for (const invocation of ["printf -v dest %s new", "printf -v buf 'abc%nDEF' dest"]) {
  test(`${invocation} retains fatal arithmetic errors in readonly nameref indexes`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`declare -ar row=(old tail); declare -n dest='row[1/0]'; if ${invocation}; then echo accepted; else echo recovered; fi; echo continued`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("division by 0"), result.stderr);
  });
}
