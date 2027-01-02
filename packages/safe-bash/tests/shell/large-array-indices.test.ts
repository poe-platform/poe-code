import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior: sparse indices are signed 64-bit integers.
for (const index of ["3", "2147483647", "2147483648", "4294967296", "9007199254740991", "9007199254740992", "9007199254740993", "9223372036854775806"]) {
  test(`sparse indexed array preserves index ${index}`, async context => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const next = String(BigInt(index) + 1n);
    const result = await shell.exec(`a[${index}]=first; a+=('second'); printf '%s\\n' "\${!a[@]}" "\${a[@]}" "\${a[${index}]}" "\${a[${next}]}" "\${a[-1]}" "\${#a[@]}"; unset 'a[${index}]'; printf '%s\\n' "\${!a[@]}" "\${a[-1]}"`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${index}\n${next}\nfirst\nsecond\nfirst\nsecond\nsecond\n2\n${next}\nsecond\n`);
  });
}

test("64-bit indices work in declarations, arithmetic and parameter assignments", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(`declare -ai a=([9223372036854775807]=4 [9007199254740993]=2); ((a[9007199254740993]++)); printf '%s\\n' "\${a[9007199254740993]}" "$((a[9223372036854775807]))"; : "\${a[4294967296]:=7}"; declare -p a; readonly a; readonly -ap`);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '3\n4\ndeclare -ai a=([4294967296]="7" [9007199254740993]="3" [9223372036854775807]="4")\ndeclare -air a=([4294967296]="7" [9007199254740993]="3" [9223372036854775807]="4")\n');
});

test("large indices retain negative offsets, namerefs and nested shell isolation", async context => {
  const { shell, commands } = setup({ limits: { maxExpansionBytes: 65536, maxExpansionFields: 512 } });
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec('a=([2]=low [9007199254740992]=first second); declare -n ref=a; printf -v "ref[-1]" %s last; [[ -v a[-1] ]] && printf present; printf "<%s>" "${a[@]: -2}" "${a[9007199254740993]@Q}"; (a[-1]=child; printf "<%s>" "${a[-1]}"); printf "<%s>" "${a[-1]}"; unset "a[-1]"; printf "<%s>" "${!a[@]}"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "present<first><last><'last'><child><last><2><9007199254740992>");
});

test("JSON session snapshots retain adjacent indices above the exact number range", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let snapshot: import("../../src/shell/types.js").ShellSessionState | undefined;
  const first = await shell.exec('a=([9007199254740992]=first second [9223372036854775807]=last)', { onState(state) { snapshot = state; } });
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(first.stderr, "");
  assert.ok(snapshot);
  const restored = await shell.exec('say "${!a[*]}" "${a[*]}" "${a[-1]}"', { state: JSON.parse(JSON.stringify(snapshot)) });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stderr, "");
  assert.equal(restored.stdout, "9007199254740992 9007199254740993 9223372036854775807 first second last last\n");
});

for (const index of ["2", "9223372036854775807"]) {
  test(`array quota still rejects a write at ${index} without publishing it`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    let snapshot: import("../../src/shell/types.js").ShellSessionState | undefined;
    const result = await shell.exec(`a[${index}]=value`, { limits: { maxExpansionFields: 1 }, onState(state) { snapshot = state; } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /private Map slot limit/);
    assert.equal(snapshot?.arrays?.a, undefined);
  });
}

for (const command of ["declare -a", "typeset -a", "local -a"]) {
  test(`${command} lists bindings without a name`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`f(){ local -ax z_array=([9007199254740993]=value); local z_scalar=other; ${command}; }; f`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // GNU Bash local lists all locals even when -a is supplied; declare filters.
    assert.deepEqual(result.stdout.split("\n").filter(line => line.includes(" z_")), [
      'declare -ax z_array=([9007199254740993]="value")',
      ...(command === "local -a" ? ['declare -- z_scalar="other"'] : []),
    ]);
  });
}

test("integer array append cannot wrap beyond the largest index", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -ai a=([9223372036854775807]=1); value=2; a+=($value) || say refused; say "${!a[*]}" "${a[*]}"');
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /index outside 0\.\.9223372036854775807/);
  assert.equal(result.stdout, "refused\n9223372036854775807 1\n");
});
