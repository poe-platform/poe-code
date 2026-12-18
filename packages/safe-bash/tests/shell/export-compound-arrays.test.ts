import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const [source, stdout] of [
  ['export jobs=(alpha beta); for job in "${jobs[@]}"; do echo "$job"; done', "alpha\nbeta\n"],
  ['export jobs=([2]="two words" [7]="" tail); declare -p jobs', 'declare -ax jobs=([2]="two words" [7]="" [8]="tail")\n'],
  ['jobs=([3]=first); export jobs+=(second); declare -p jobs', 'declare -ax jobs=([3]="first" [4]="second")\n'],
  ['export -- label=ready jobs=() more=(alpha beta); declare -p label jobs more', 'declare -x label="ready"\ndeclare -ax jobs=()\ndeclare -ax more=([0]="alpha" [1]="beta")\n'],
  ['export jobs=(old); export -n jobs=(new); declare -p jobs', 'declare -a jobs=([0]="new")\n'],
  ['declare -ai jobs=(1); export jobs+=(2+3); declare -p jobs', 'declare -aix jobs=([0]="1" [1]="5")\n'],
  ['f(){ export jobs=(alpha beta); }; f; declare -p jobs; envget jobs', 'declare -ax jobs=([0]="alpha" [1]="beta")\n<unset>'],
  ['declare -n ref=jobs; export ref=(alpha beta); declare -p jobs', 'declare -ax jobs=([0]="alpha" [1]="beta")\n'],
  ['export jobs="(alpha beta)"; declare -p jobs', 'declare -x jobs="(alpha beta)"\n'],
] as const) {
  test(`export compound array: ${source}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const [source, stdout, stderr, exitCode] of [
  ['export -q jobs=(${seen:=changed}); declare -p jobs; echo "${seen-unset}"', 'declare -a jobs=([0]="changed")\nchanged\n', 'shell: line 1: export: -q: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n', 0],
  ['declare -ar jobs=(old); export jobs=(${seen:=changed}); echo unreachable', '', 'shell: line 1: jobs: readonly variable\n', 1],
] as const) {
  test(`export compound array errors: ${source}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
    assert.equal(result.exitCode, exitCode);
  });
}
