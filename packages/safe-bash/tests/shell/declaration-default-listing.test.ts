import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// GNU Bash 5.2, LC_ALL=C.UTF-8. Select user variables to omit host-specific builtins.
const declarations = String.raw`
  local -i audit_integer=12;
  local -u audit_upper=MiX;
  local audit_empty='' audit_plain=hello audit_space='two words';
  local audit_special=$'a"\\\nb' audit_unset;
  local -a audit_array=([3]='two words') audit_array_empty=() audit_array_unset;
  local -A audit_map=([key]='two words');`;
const localListing = [
  'declare -a audit_array=([3]="two words")',
  'declare -a audit_array_empty=()',
  'declare -a audit_array_unset',
  'declare -- audit_empty=""',
  'declare -i audit_integer="12"',
  'declare -A audit_map=([key]="two words" )',
  'declare -- audit_plain="hello"',
  'declare -- audit_space="two words"',
  String.raw`declare -- audit_special=$'a"\\\nb'`,
  'declare -- audit_unset',
  'declare -u audit_upper="MIX"',
];
const shellListing = [
  'audit_array=([3]="two words")',
  'audit_array_empty=()',
  'audit_caller=caller',
  'audit_empty=',
  'audit_global=global',
  'audit_integer=12',
  'audit_map=([key]="two words" )',
  'audit_plain=hello',
  "audit_space='two words'",
  String.raw`audit_special=$'a"\\\nb'`,
  'audit_upper=MIX',
];
const allDeclarations = [
  ...localListing.slice(0, 3), 'declare -- audit_caller="caller"',
  localListing[3]!, 'declare -x audit_global="global"', ...localListing.slice(4),
];
const selected = (output: string) => output.split("\n").filter(line => /^(?:declare -\S+ )?audit_\w+(?:=|$)/u.test(line));

for (const command of ["declare", "typeset", "local"]) {
  for (const options of ["", "+i", "+u", "+x", "+a", "+A"]) {
    for (const print of ["", "-p"]) {
      test(`${command} ${options} ${print} lists visible bindings without changing them`, async t => {
        const { shell, fs } = setup({ env: { LC_ALL: "C.UTF-8" } });
        t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
        const result = await shell.exec(`
          export audit_global=global;
          outer() { local audit_caller=caller; inner; };
          inner() {
            ${declarations}
            ${command} ${options} ${print};
            say checkpoint;
            declare -p;
          };
          outer`, { signal: AbortSignal.timeout(5000) });
        const [listing, after] = result.stdout.split("checkpoint\n");
        assert.deepEqual([selected(listing!), result.stderr, result.exitCode], [
          command === "local" ? localListing : print ? allDeclarations : shellListing, "", 0,
        ]);
        assert.deepEqual(selected(after!), allDeclarations);
      });
    }
  }
}

for (const command of ["declare", "typeset", "set"]) {
  test(`${command} includes function definitions only in the default listing`, async t => {
    const { shell, fs } = setup();
    t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
    const result = await shell.exec(`audit_fn() { say hello; }; ${command}`, { signal: AbortSignal.timeout(5000) });
    assert.deepEqual([result.stderr, result.exitCode], ["", 0]);
    assert.ok(result.stdout.endsWith("audit_fn () \n{ \n    say hello\n}\n"), result.stdout);
    if (command !== "set") {
      const printed = await shell.exec(`audit_fn() { say hello; }; ${command} -p`, { signal: AbortSignal.timeout(5000) });
      assert.deepEqual([printed.stderr, printed.exitCode], ["", 0]);
      assert.ok(!printed.stdout.includes("audit_fn"));
    }
  });
}
