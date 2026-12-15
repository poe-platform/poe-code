import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior; reference commands do not run in this suite.
test("child environment keeps integer-looking text and restores the parent value", async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec('declare -i n=3; n=2+3 bash -c \'echo "$n"\'; echo "$n"');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["2+3\n3\n", "", 0]);
});

for (const [flag, parent] of [["u", "PARENT"], ["l", "parent"]]) {
  test(`child filename override ignores -${flag} and restores the parent after failure`, async t => {
    const { shell, fs, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -${flag} filename=Parent;
      filename=MiXeD.txt bash -c 'printf contents > "/$filename"; exit 7';
      child_status=$?; declare -p filename; filename=NeXt; echo "$filename"; exit "$child_status"`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      `declare -${flag} filename="${parent}"\n${flag === "u" ? "NEXT" : "next"}\n`, "", 7,
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/MiXeD.txt")), "contents");
  });
}

for (const [flag, initial, value, parent, appended] of [
  ["i", "3", "2+3", "3", "8"],
  ["u", "old", "mIx", "OLD", "OLDMIX"],
  ["l", "OLD", "mIx", "old", "oldmix"],
]) {
  test(`command environment replaces -${flag} values literally but appends with parent attributes`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`declare -${flag} value=${initial};
      value=${value} envget value; say;
      value+=${value} envget value; say;
      declare -p value`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      `${value}\n${appended}\ndeclare -${flag} value="${parent}"\n`, "", 0,
    ]);
  });
}
