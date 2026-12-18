import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C; no native shell is run here.
for (const kind of ["a", "A"]) {
  for (const [attribute, initial, assignment, expected] of [
    ["i", "old", "2+3", "5"],
    ["u", "MiXeD", "next", "NEXT"],
    ["l", "MiXeD", "NEXT", "next"],
  ]) {
    test(`declare -${kind}${attribute} preserves scalar text until assignment`, async t => {
      const { shell, commands } = setup({ env: { LC_ALL: "C" } });
      t.after(() => shell.dispose());
      for (const command of basicCommands()) commands.register(command);

      const result = await shell.exec(`x=${initial}; declare -${kind}${attribute} x; status=$?; echo "\${x[0]}"; declare -p x; x[1]=${assignment}; echo "\${x[0]} \${x[1]}"; x[0]=${assignment}; echo "\${x[0]}"; exit "$status"`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `${initial}\ndeclare -${kind}${attribute} x=([0]="${initial}"${kind === "A" ? " " : ""})\n${initial} ${expected}\n${expected}\n`);
    });
  }
}

test("local array attributes preserve inherited scalar bytes", async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const result = await shell.exec("x=$'a\\xff'; f() { local -Iau x; echo -n \"${x[0]}\"; x[0]=b; echo -n \"${x[0]}\"; }; f; echo -n \"$x\"");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, new Uint8Array([97, 255, 66, 97, 255]));
});
