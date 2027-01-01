import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2 and LC_ALL=C; no native shell runs in these tests.
for (const [name, source, stdout] of [
  ["scalar assignment and removal", "declare -t v; v=12; printf \"<%s>\\n\" \"${v@a}\" \"${v@A}\"; declare -p v; typeset +t v; v+=3; printf \"<%s>\\n\" \"${v@a}\"; declare -p v", "<t>\n<declare -t v='12'>\ndeclare -t v=\"12\"\n<>\ndeclare -- v=\"123\"\n"],
  ["combined attribute order and removal", "declare -xt x=12; declare -ut u=MiX; declare -lt l=MiX; declare -it i=3+4; declare -rt r=12; printf \"<%s>\\n\" \"${x@a}\" \"${u@a}\" \"${l@a}\" \"${i@a}\" \"${r@a}\"; declare -p x u l i r; declare +t x u l i r; declare -p x u l i r", "<tx>\n<tu>\n<tl>\n<it>\n<rt>\ndeclare -tx x=\"12\"\ndeclare -tu u=\"MIX\"\ndeclare -tl l=\"mix\"\ndeclare -it i=\"7\"\ndeclare -rt r=\"12\"\ndeclare -x x=\"12\"\ndeclare -u u=\"MIX\"\ndeclare -l l=\"mix\"\ndeclare -i i=\"7\"\ndeclare -r r=\"12\"\n"],
  ["indexed assignments and removal", "typeset -atx v=([0]=12 [3]=34); v[0]+=5; v+=(56); printf \"<%s>\\n\" \"${v[@]@a}\" \"${v[*]@a}\"; declare -p v; typeset +t v; declare -p v", "<atx>\n<atx>\n<atx>\n<atx atx atx>\ndeclare -atx v=([0]=\"125\" [3]=\"34\" [4]=\"56\")\ndeclare -ax v=([0]=\"125\" [3]=\"34\" [4]=\"56\")\n"],
  ["associative assignments and removal", "declare -Ati v=([key]=12); v[key]+=3; printf \"<%s>\\n\" \"${v[@]@a}\"; declare -p v; declare +t v; declare -p v", "<Ait>\ndeclare -Ait v=([key]=\"15\" )\ndeclare -Ai v=([key]=\"15\" )\n"],
  ["declare and typeset function locals", "v=outer; f(){ declare -t v=12; typeset -at a=(one two); typeset -At m=([key]=value); printf \"<%s>\\n\" \"${v@a}\" \"${a[@]@a}\" \"${m[@]@a}\"; declare -p v a m; }; f; declare -p v", "<t>\n<at>\n<at>\n<At>\ndeclare -t v=\"12\"\ndeclare -at a=([0]=\"one\" [1]=\"two\")\ndeclare -At m=([key]=\"value\" )\ndeclare -- v=\"outer\"\n"],
  ["local entrypoint and removal", "v=outer; f(){ local -t v=12; local -at a=(one two); local -At m=([key]=value); printf \"<%s>\\n\" \"${v@a}\" \"${a[@]@a}\" \"${m[@]@a}\"; local -p v a m; local +t v a m; local -p v a m; }; f; declare -p v", "<t>\n<at>\n<at>\n<At>\ndeclare -t v=\"12\"\ndeclare -at a=([0]=\"one\" [1]=\"two\")\ndeclare -At m=([key]=\"value\" )\ndeclare -- v=\"12\"\ndeclare -a a=([0]=\"one\" [1]=\"two\")\ndeclare -A m=([key]=\"value\" )\ndeclare -- v=\"outer\"\n"],
  ["inheritance and local shadow restoration", "declare -tx v=12; declare -at a=([0]=12 [3]=34); declare -At m=([key]=value); f(){ local -I v a m; declare -p v a m; local +t v a m; v=changed; a[0]=changed; m[key]=changed; declare -p v a m; }; f; declare -p v a m", "declare -tx v=\"12\"\ndeclare -at a=([0]=\"12\" [3]=\"34\")\ndeclare -At m=([key]=\"value\" )\ndeclare -x v=\"changed\"\ndeclare -a a=([0]=\"changed\" [3]=\"34\")\ndeclare -A m=([key]=\"changed\" )\ndeclare -tx v=\"12\"\ndeclare -at a=([0]=\"12\" [3]=\"34\")\ndeclare -At m=([key]=\"value\" )\n"],
  ["unassigned and assigned empty fields", "declare -t v empty=\"\"; declare -at a b=(); declare -At m n=(); show(){ printf \"%s:\" \"$#\"; printf \"<%s>\" \"$@\"; printf \"\\n\"; }; show \"${v@a}\" \"${empty@a}\"; show L \"${a[@]@a}\" \"${b[@]@a}\" R; show L \"${m[@]@a}\" \"${n[@]@a}\" R; declare -p v empty a b m n", "2:<t><t>\n3:<L><at><R>\n3:<L><At><R>\ndeclare -t v\ndeclare -t empty=\"\"\ndeclare -at a\ndeclare -at b=()\ndeclare -At m\ndeclare -At n=()\n"],
  ["associative per element fields", "declare -At m=([one]=12 [two]=34); printf \"<%s>\\n\" \"${m[@]@a}\" \"${m[*]@a}\"", "<At>\n<At>\n<At At>\n"],
  ["filtered declaration listing", "declare -t traced=12; declare -at items=(one); declare plain=3; declare -tp", "declare -at items=([0]=\"one\")\ndeclare -t traced=\"12\"\n"],
  ["variable trace does not trace functions or enable xtrace", "declare -t f=12; f(){ f=34; :; }; d=0; trap \"((d++))\" DEBUG; f; count=$d; trap - DEBUG; printf \"debug=%s\\n\" \"$count\"; trap \"printf RETURN\" RETURN; f; [[ $- == *x* ]]; printf \"xtrace=%s;v=%s\\n\" \"$?\" \"$f\"", "debug=2\nxtrace=1;v=34\n"],
  ["subshell and unset isolation", "declare -t v=12; (declare +t v; declare -p v); declare -p v; unset v; v=34; declare -p v", "declare -- v=\"12\"\ndeclare -t v=\"12\"\ndeclare -- v=\"34\"\n"],
] as const) {
  test(`variable trace attributes: ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    shell.register(createPrintfCommand());
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
  });
}

test("variable trace attributes survive sessions and JSON without changing saved snapshots", async t => {
  const { shell } = setup();
  const session = shell.createSession();
  t.after(async () => { await session.dispose(); await shell.dispose(); });
  const initialized = await session.exec('declare -tx v=12; declare -at a=([0]=12 [3]=34); declare -At m=([key]=value); declare -t unsetScalar emptyScalar=""; declare -at unsetArray emptyArray=(); declare -At unsetMap emptyMap=()');
  assert.deepEqual([initialized.stdout, initialized.stderr, initialized.exitCode], ["", "", 0]);
  const saved = session.state;
  const savedJSON = JSON.stringify(saved);
  const inspect = 'declare -p v a m unsetScalar emptyScalar unsetArray emptyArray unsetMap emptyMap';
  // GNU Bash 5.2 declarations distinguish unassigned variables from empty values.
  const original = 'declare -tx v="12"\ndeclare -at a=([0]="12" [3]="34")\ndeclare -At m=([key]="value" )\ndeclare -t unsetScalar\ndeclare -t emptyScalar=""\ndeclare -at unsetArray\ndeclare -at emptyArray=()\ndeclare -At unsetMap\ndeclare -At emptyMap=()\n';
  for (const state of [saved, JSON.parse(savedJSON)]) {
    const restored = shell.createSession(state);
    t.after(() => restored.dispose());
    const read = await restored.exec(inspect);
    assert.deepEqual([read.stdout, read.stderr, read.exitCode], [original, "", 0]);
    const changed = await restored.exec('v=56; a[0]=78; m[key]=changed; declare +t v a m; declare -p v a m');
    assert.deepEqual([changed.stdout, changed.stderr, changed.exitCode], [
      'declare -x v="56"\ndeclare -a a=([0]="78" [3]="34")\ndeclare -A m=([key]="changed" )\n', "", 0,
    ]);
    assert.equal(JSON.stringify(saved), savedJSON);
  }
  const read = await session.exec(inspect);
  assert.deepEqual([read.stdout, read.stderr, read.exitCode], [original, "", 0]);
});
