import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded Bash expectations: lookup, fallback expansion, then assignment lookup.
const cases = [
  ['a=(); i=0; say "${a[i]:=$((i=2))}" "$i"; declare -p a', '2 2\ndeclare -a a=([2]="2")\n'],
  ['a=(); i=0; say "${a[i++]:=NEW}" "$i"; declare -p a', 'NEW 2\ndeclare -a a=([1]="NEW")\n'],
  ['a=(); i=0; say "${a[i++]=NEW}" "$i"; declare -p a', 'NEW 2\ndeclare -a a=([1]="NEW")\n'],
  ['a=(""); i=0; say "${a[i++]:=NEW}" "$i"; declare -p a', 'NEW 2\ndeclare -a a=([0]="" [1]="NEW")\n'],
  ['a=(); i=0; say "${a[i++]:=${w:=two words}}" "$i" "$w"; declare -p a', 'two words 2 two words\ndeclare -a a=([1]="two words")\n'],
  ['a=(); i=0; n=0; say "${a[i++]:=$((n+=1))$((i+=2))}" "$i" "$n"; declare -p a', '13 4 1\ndeclare -a a=([3]="13")\n'],
  ['a=(); i=0; j=(1 2); say "${a[j[i++]]:=NEW}" "$i"; declare -p a', 'NEW 2\ndeclare -a a=([2]="NEW")\n'],
  ['a=(); i=0; declare -n ref=a; say "${ref[i++]:=NEW}" "$i"; declare -p a', 'NEW 2\ndeclare -a a=([1]="NEW")\n'],
  ['a=(); b=(); i=0; n=0; say "${a[i++]:=${b[i++]:=$((n+=1))}}" "$i" "$n"; declare -p a b', '1 4 1\ndeclare -a a=([3]="1")\ndeclare -a b=([2]="1")\n'],
  ['a=(""); i=0; n=0; say "${a[i++]=$((n+=1))}" "$i" "$n"; declare -p a', ' 1 0\ndeclare -a a=([0]="")\n'],
  ['a=(old); i=0; n=0; say "${a[i++]:=$((n+=1))}" "$i" "$n"; declare -p a', 'old 1 0\ndeclare -a a=([0]="old")\n'],
  ['a=(old); i=0; n=0; say "${a[i++]=$((n+=1))}" "$i" "$n"; declare -p a', 'old 1 0\ndeclare -a a=([0]="old")\n'],
  ['a=(); i=0; n=0; say "${a[i++]-$((n+=1))}" "$i" "$n"; declare -p a', '1 1 1\ndeclare -a a=()\n'],
  ['a=(""); i=0; n=0; say "${a[i++]:-$((n+=1))}" "$i" "$n"; declare -p a', '1 1 1\ndeclare -a a=([0]="")\n'],
  ['a=(); i=0; n=0; say "${a[i++]+$((n+=1))}" "$i" "$n"; declare -p a', ' 1 0\ndeclare -a a=()\n'],
  ['a=(""); i=0; n=0; say "${a[i++]+$((n+=1))}" "$i" "$n"; declare -p a', '1 1 1\ndeclare -a a=([0]="")\n'],
  ['a=(""); i=0; n=0; say "${a[i++]:+$((n+=1))}" "$i" "$n"; declare -p a', ' 1 0\ndeclare -a a=([0]="")\n'],
  ['a=(old); i=0; n=0; say "${a[i++]:+$((n+=1))}" "$i" "$n"; declare -p a', '1 1 1\ndeclare -a a=([0]="old")\n'],
] as const;

for (const [source, stdout] of cases) {
  test(`indexed default assignment: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
