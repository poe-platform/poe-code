import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C.
for (const kind of ["a", "A"]) {
  for (const [source, value, attributes] of [
    [`x=old; declare -${kind} x+=more`, "oldmore", kind],
    [`x=old; declare -${kind} x=more`, "more", kind],
    [`x=old; typeset -${kind} x+=more`, "oldmore", kind],
    [`declare -${kind} x+=more`, "more", kind],
    [`x=; declare -${kind} x+=more`, "more", kind],
    [`x=old; declare -${kind} x+=`, "old", kind],
    [`x=7; declare -${kind}i x+=2+3`, "12", `${kind}i`],
    [`f(){ local x=old; local -${kind} x+=more; declare -g result=$x; }; f; declare -${kind} x=$result`, "oldmore", kind],
  ] as const) {
    test(`scalar array declaration: ${source}`, async t => {
      const { shell, commands } = setup({ env: { LC_ALL: "C" } });
      t.after(() => shell.dispose());
      for (const command of basicCommands()) commands.register(command);
      const result = await shell.exec(`${source}; status=$?; echo "\${x[@]}"; declare -p x; exit "$status"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${value}\ndeclare -${attributes} x=([0]="${value}"${kind === "A" ? " " : ""})\n`);
    });
  }
}

for (const kind of ["a", "A"]) {
  test(`scalar append preserves bytes when declaring -${kind}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(`x=$'\\xff'; declare -${kind} x+=$'\\xfe'; status=$?; printf %s "\${x[0]}"; exit "$status"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new Uint8Array([255, 254]));
  });
}
