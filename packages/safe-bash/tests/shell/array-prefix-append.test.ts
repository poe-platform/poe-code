import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior, LC_ALL=C; no native shell runs in these tests.
for (const consumer of [
  `bash -c 'echo "$x"'`,
  `f`,
  `eval 'echo "$x"'`,
]) {
  test(`array prefix append uses element zero for ${consumer}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`x=(old keep); f() { echo "$x"; }; x+=more ${consumer}; status=$?; echo "\${x[@]}"; exit "$status"`);
    assert.equal(result.stdout, "oldmore\nold keep\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [source, expected] of [
  [`x=([4]=keep); x+=more eval 'echo "$x"'; declare -p x`, 'more\ndeclare -a x=([4]="keep")\n'],
  [`declare -ai x=([0]=7 [4]=9); x+=2+3 eval 'echo "$x"'; declare -p x`, '12\ndeclare -ai x=([0]="7" [4]="9")\n'],
  [`declare -A x=([other]=keep [0]=old); x+=more eval 'echo "$x"'; echo "\${x[0]} \${x[other]}"`, "oldmore\nold keep\n"],
  [`x=(old keep); x+=one x+=two eval 'echo "$x"'; echo "\${x[@]}"`, "oldonetwo\nold keep\n"],
] as const) {
  test(`array prefix append retains the caller binding: ${source}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("array prefix append preserves raw bytes and restores the caller", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec(String.raw`x=($'\xff' keep); x+=$'\xfe' eval 'printf %s "$x"'; ` + 'printf %s "${x[@]}"');
  assert.deepEqual(result.stdoutBytes, new Uint8Array([255, 254, 255, 107, 101, 101, 112]));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
