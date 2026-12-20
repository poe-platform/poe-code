import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 results, with LC_ALL=C.
for (const [source, stdout] of [
  ["x=(outer); f(){ local x=(inner); declare -g -i 'x[1]'; x[0]=2+3; echo \"in $x\"; }; f; x[0]=3+4; echo \"out $x\"", "in 2+3\nout 7\n"],
  ["x=(outer); f(){ local x=(inner); declare -g -i x; x[0]=2+3; echo \"in $x\"; }; f; x[0]=3+4; echo \"out $x\"", "in 2+3\nout 7\n"],
  ['x="one flag=changed"; flag=old; declare v[0]=$x; echo "$? [${v[0]}] $flag"', "0 [one flag=changed] old\n"],
  ['x="one flag=changed"; flag=old; v=(outer); f(){ local v[0]=$x; echo "$? [${v[0]}] $flag"; }; f; echo "[${v[0]}] $flag"', "0 [one flag=changed] old\n[outer] old\n"],
  ['x="two words"; key="key with spaces"; declare -A v; declare v[$key]=$x; echo "$? [${v[$key]}] ${#v[@]}"', "0 [two words] 1\n"],
  ['set -- first second; declare v[1]="$@"; echo "$? [${v[1]}] ${#v[@]}"', "0 [first second] 1\n"],
  ['x=" two words"; v=(old); typeset v[0]+=$x; echo "$? [${v[0]}]"', "0 [old two words]\n"],
  ['declare v[0]=$(echo "two words"); echo "$? [${v[0]}]"', "0 [two words]\n"],
  ['a=(first second); declare v[1]="${a[@]}"; echo "$? [${v[1]}] ${#v[@]}"', "0 [first second] 1\n"],
  [': > v0=match; declare v[0]=*; echo "$? [${v[0]}] ${v0-unset}"', "0 [*] unset\n"],
  ['entry="v[0]=one flag=changed"; flag=old; declare $entry; echo "$? [${v[0]}] $flag"', "0 [one] changed\n"],
  ['x="one flag=changed"; flag=old; declare "v[0]=$x"; echo "$? [${v[0]}] $flag"', "0 [one flag=changed] old\n"],
  ["a=(old); declare 'a[0]=new'; echo \"${a[0]}\"", "new\n"],
  ['a=(old keep); entry="a[3]=two words"; declare "$entry"; declare -p a', 'declare -a a=([0]="old" [1]="keep" [3]="two words")\n'],
  ["a=(old keep); declare 'a[1]+=new'; declare -p a", 'declare -a a=([0]="old" [1]="keepnew")\n'],
  ["declare -ai 'a[2]=2+3'; declare -p a", 'declare -ai a=([2]="5")\n'],
  ["declare -a 'a[2]=(literal)'; declare -p a", 'declare -a a=([0]="literal")\n'],
  ["a=(old keep); i=0; declare 'a[i+=1]=new'; declare -p a; echo \"$i\"", 'declare -a a=([0]="old" [1]="new")\n1\n'],
  ["a=(outer); f(){ declare 'a[2]=inner'; declare -p a; }; f; declare -p a", 'declare -a a=([2]="inner")\ndeclare -a a=([0]="outer")\n'],
  ["a=(outer); f(){ local 'a[2]=inner'; declare -p a; }; f; declare -p a", 'declare -a a=([2]="inner")\ndeclare -a a=([0]="outer")\n'],
  ["typeset 'a[2]=new'; declare -p a", 'declare -a a=([2]="new")\n'],
  ["a=old; declare 'a[2]=new'; declare -p a", 'declare -a a=([0]="old" [2]="new")\n'],
  ["a=old; declare 'a[2]'; declare -p a", 'declare -a a=([0]="old")\n'],
  ["declare 'a[2]'; declare -p a", 'declare -a a\n'],
  ["a=(old keep); declare 'a[-1]=new'; declare -p a", 'declare -a a=([0]="old" [1]="new")\n'],
  ["declare -ai a=([2]=5); declare 'a[2]+=2+3'; declare -p a", 'declare -ai a=([2]="10")\n'],
  ["indexes=(2); declare 'a[indexes[0]]=new'; declare -p a", 'declare -a a=([2]="new")\n'],
  ["declare -A a; declare 'a[key]=new'; declare -p a", 'declare -A a=([key]="new" )\n'],
  ["a=(outer); f(){ local a=(inner); declare -g 'a[2]=new'; declare -p a; }; f; declare -p a", 'declare -a a=([0]="inner" [2]="new")\ndeclare -a a=([0]="outer")\n'],
  ["x=outer; f(){ local x=inner; declare -g 'x[1]=new'; echo \"in ${x[@]}\"; }; f; echo \"out ${x[@]}\"; declare -p x", 'in inner new\nout outer\ndeclare -a x=([0]="outer")\n'],
  ["x=outer; f(){ local x=inner; x[1]=new; echo \"in ${x[@]}\"; }; f; echo \"out ${x[@]}\"; declare -p x", 'in inner new\nout outer\ndeclare -- x="outer"\n'],
  ["x=outer; f(){ local x=(inner tail); declare -g 'x[1]=new'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="inner" [1]="new")\ndeclare -a x=([0]="outer")\n'],
  ["x=outer; f(){ local x=inner; declare -g 'x[1]'; declare -p x; }; f; declare -p x", 'declare -- x="inner"\ndeclare -a x=([0]="outer")\n'],
  ["x=outer; f(){ local x=inner; declare -gu 'x[1]=new'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="inner" [1]="new")\ndeclare -au x=([0]="outer")\n'],
  ["x=outer; f(){ local x=inner; declare -ga 'x[1]=(literal)'; declare -p x; }; f; declare -p x", 'declare -- x="inner"\ndeclare -a x=([0]="literal")\n'],
  ["x=outer; f(){ local x=inner; declare -g 'x[0]+=new'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="innernew")\ndeclare -a x=([0]="outer")\n'],
  ["x=outer; f(){ local x=middle; g; declare -p x; }; g(){ local x=inner; declare -g 'x[1]=new'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="inner" [1]="new")\ndeclare -- x="middle"\ndeclare -a x=([0]="outer")\n'],
  ["declare -A x=([key]=outer); f(){ local x=inner; declare -g 'x[key]=new'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="new")\ndeclare -A x=([key]="outer" )\n'],
  ["declare -i x=7; f(){ local x=inner; declare -g 'x[1]+=2+3'; declare -p x; }; f; declare -p x", 'declare -a x=([0]="inner" [1]="2+3")\ndeclare -ai x=([0]="7")\n'],
  ["x=outer; i=0; f(){ local x=inner; declare -g 'x[i+=1]=new'; declare -p x; }; f; declare -p x; echo $i", 'declare -a x=([0]="inner" [1]="new")\ndeclare -a x=([0]="outer")\n1\n'],
] as const) {
  test(`indexed declaration operand: ${source}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [declaration, diagnostic] of [
  ["declare 'a[]=new'", "not a valid identifier"],
  ["declare -n 'a[0]=target'", "reference variable cannot be an array"],
  ["declare 'a[0]tail=new'", "not a valid identifier"],
  ["export 'a[0]=new'", "not a valid identifier"],
  ["readonly 'a[0]=new'", "not a valid identifier"],
  ["readonly a; declare 'a[0]=new'", "readonly variable"],
] as const) {
  test(`invalid indexed declaration preserves state: ${declaration}`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(`a=(old); ${declaration}; status=$?; declare -p a; exit "$status"`);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(result.stdout, `declare -${declaration.startsWith("readonly a;") ? "ar" : "a"} a=([0]="old")\n`);
  });
}

for (const source of [
  "declare $'a[2]=\\xff'; echo -n \"${a[2]}\"",
  "x=$'\\xff'; declare a[2]=$x; echo -n \"${a[2]}\"",
]) test(`indexed declaration operands preserve assigned bytes: ${source}`, async t => {
  const { shell, commands } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  for (const command of basicCommands()) commands.register(command);
  const result = await shell.exec(source);
  assert.deepEqual(result.stdoutBytes, new Uint8Array([255]));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
