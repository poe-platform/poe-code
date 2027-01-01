import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// GNU Bash 5.2, LC_ALL=C. Select user variables to omit host-specific builtins.
for (const command of ["declare", "typeset", "local"]) {
  for (const [flag, value, printed] of [
    ["i", "3+9", "12"], ["u", "MiX", "MIX"], ["l", "MiX", "mix"],
    ["r", "MiX", "MiX"], ["x", "MiX", "MiX"], ["t", "MiX", "MiX"],
  ]) {
    for (const print of ["", "p"]) {
      test(`${command} -${print}${flag} lists unset, empty and populated bindings`, async t => {
        const { shell } = setup({ env: { LC_ALL: "C" } });
        t.after(() => shell.dispose());
        const declarations = `
          ${command} -${flag} audit_scalar_unset audit_scalar_empty="" audit_scalar_value=${value};
          ${command} -a${flag} audit_array_unset audit_array_empty=() audit_array_value=([3]=${value});
          ${command} -A${flag} audit_map_unset audit_map_empty=() audit_map_value=([key]=${value});
          ${command} audit_plain=excluded;
          ${command} -${print}${flag}`;
        const result = await shell.exec(command === "local" ? `f() { ${declarations}; }; f` : declarations);
        const selected = result.stdout.split("\n").filter(line => /^declare -\S+ audit_/u.test(line)).join("\n");
        assert.deepEqual([selected, result.stderr, result.exitCode], [[
          `declare -a${flag} audit_array_empty=()`,
          `declare -a${flag} audit_array_unset`,
          `declare -a${flag} audit_array_value=([3]="${printed}")`,
          `declare -A${flag} audit_map_empty=()`,
          `declare -A${flag} audit_map_unset`,
          `declare -A${flag} audit_map_value=([key]="${printed}" )`,
          ...(command === "local" ? ['declare -- audit_plain="excluded"'] : []),
          `declare -${flag} audit_scalar_empty="${flag === "i" ? "0" : ""}"`,
          `declare -${flag} audit_scalar_unset`,
          `declare -${flag} audit_scalar_value="${printed}"`,
        ].join("\n"), "", 0]);
      });
    }
  }

  for (const print of ["", "p"]) {
    for (const [filter, stdout] of [
      ["rx", 'declare -irtxu audit_both="12"\ndeclare -x audit_export\ndeclare -ar audit_readonly=([0]="one")'],
      ["arx", 'declare -ar audit_readonly=([0]="one")'],
      ["Arx", ""],
      ["n", 'declare -n audit_reference="audit_plain"'],
    ]) {
      test(`${command} -${print}${filter} combines filters and retains full metadata`, async t => {
        const { shell } = setup({ env: { LC_ALL: "C" } });
        t.after(() => shell.dispose());
        const source = `
          ${command} -irtxu audit_both=12;
          ${command} -x audit_export;
          ${command} -ar audit_readonly=(one);
          ${command} audit_plain=value;
          ${command} -n audit_reference=audit_plain;
          ${command} -${print}${filter}`;
        const result = await shell.exec(command === "local" ? `f() { ${source}; }; f` : source);
        const selected = result.stdout.split("\n").filter(line => /^declare -\S+ audit_/u.test(line)).join("\n");
        assert.deepEqual([selected, result.stderr, result.exitCode], [command === "local"
          ? 'declare -irtxu audit_both="12"\ndeclare -x audit_export\ndeclare -- audit_plain="value"\ndeclare -ar audit_readonly=([0]="one")\ndeclare -n audit_reference="audit_plain"'
          : stdout, "", 0]);
      });
    }

    test(`${command} -${print}i respects local visibility and shadowing`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(`
        declare -i audit_global=1 audit_shadow=2;
        outer() { local -i audit_caller=3; inner; };
        inner() { local audit_shadow=hidden; local -i audit_inner=4; ${command} -${print}i; };
        outer`);
      const selected = result.stdout.split("\n").filter(line => /^declare -\S+ audit_/u.test(line)).join("\n");
      assert.deepEqual([selected, result.stderr, result.exitCode], [command === "local"
        ? 'declare -i audit_inner="4"\ndeclare -- audit_shadow="hidden"'
        : 'declare -i audit_caller="3"\ndeclare -i audit_global="1"\ndeclare -i audit_inner="4"', "", 0]);
    });
  }
}
