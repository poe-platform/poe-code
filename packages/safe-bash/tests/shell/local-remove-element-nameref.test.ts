import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 output, LC_ALL=C.UTF-8; no host shell is used in CI.
function check(label: string, source: string, stdout: string): void {
  test(label, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C.UTF-8" } });
    context.after(() => shell.dispose());
    commands.register(createPrintfCommand());
    const result = await shell.exec(source);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode },
      { stdout, stderr: "", status: 0 });
  });
}

check("local element nameref removal through a chain",
  `a=([5]=other); declare -n link=r; f(){ local -n r='a[5]'; declare +n link; link=changed; printf 'values=<%s><%s><%s>\\n' "$r" "$link" "\${a[5]}"; }; f`,
  "values=<changed><changed><other>\n");

check("local element nameref removal retains the reference attribute",
  `a=([5]=other); f(){ local -n r='a[5]'; declare +n r; [[ -R r ]]; printf 'ref=%s\\n' "$?"; declare -p r; }; f`,
  'ref=0\ndeclare -n r="a[5]"\n');

for (const associative of [false, true]) for (const chain of [false, true]) {
  for (const posix of [false, true]) for (const initial of ["", "other"]) {
    const element = associative ? "a[key]" : "a[5]";
    const target = chain ? "link" : "r";
    check(`local +n element binding: associative=${associative}, chain=${chain}, posix=${posix}, initial=${initial}`,
      `${posix ? "set -o posix; " : ""}${associative ? "declare -A a=([key]=" : "a=([5]="}'${initial}'); r=outer; declare -n link=r;
f(){ local -n r='${element}'; declare +n ${target}; printf 'declare=%s\\n' "$?";
printf 'before=<%s><%s><%s>\\n' "$r" "$link" "\${${element}}";
${target}=changed; [[ -R r ]]; printf 'r-ref=%s\\n' "$?"; [[ -R link ]]; printf 'link-ref=%s\\n' "$?";
printf 'after=<%s><%s><%s>\\n' "$r" "$link" "\${${element}}"; declare -p r link; };
f; printf 'outer=<%s><%s><%s>\\n' "$r" "$link" "\${${element}}"; declare -p r link; f`,
      `declare=0\nbefore=<><><${initial}>\nr-ref=0\nlink-ref=0\nafter=<changed><changed><${initial}>\ndeclare -n r="${element}"\ndeclare -n link="r"\n` +
      `outer=<outer><outer><${initial}>\ndeclare -- r="outer"\ndeclare -n link="r"\n` +
      `declare=0\nbefore=<><><${initial}>\nr-ref=0\nlink-ref=0\nafter=<changed><changed><${initial}>\ndeclare -n r="${element}"\ndeclare -n link="r"\n`);
  }
}

for (const declaration of ["declare +n r=changed", "local +n r=changed", "typeset +n r=changed"]) {
  check(`${declaration} assigns the literal local binding`,
    `a=([5]=other); f(){ local -n r='a[5]'; ${declaration}; printf 'declare=%s\\n' "$?"; declare -p r; printf '<%s><%s>\\n' "$r" "\${a[5]}"; }; f; printf '<%s>\\n' "\${a[5]}"`,
    'declare=0\ndeclare -n r="a[5]"\n<changed><other>\n<other>\n');
}

for (const [label, source, stdout] of [
  ["repeated removal", `a=([5]=other); f(){ local -n r='a[5]'; declare +n r; r=one; declare +n r; declare -p r; printf '<%s><%s>\\n' "$r" "\${a[5]}"; }; f`,
    'declare -- r="a[5]"\n<a[5]><other>\n'],
  ["nested local restoration", `a=([5]=other); g(){ local -n r='a[5]'; declare +n r; declare -p r; printf '<%s>\\n' "$r"; r=inner; }; f(){ local -n r='a[5]'; declare +n r; r=outer; g; declare -p r; printf '<%s><%s>\\n' "$r" "\${a[5]}"; }; f; printf '<%s>\\n' "\${a[5]}"`,
    'declare -- r="a[5]"\n<a[5]>\ndeclare -n r="a[5]"\n<outer><other>\n<other>\n'],
  ["scalar target", `a=other; declare -n link=r; f(){ local -n r=a; declare +n link; link=changed; declare -p r link; printf '<%s><%s><%s>\\n' "$r" "$link" "$a"; }; f`,
    'declare -n r="a"\ndeclare -- link="changed"\n<other><changed><other>\n'],
  ["unset reference", `a=([5]=other); f(){ local -n r='a[5]'; unset -n r; printf 'unset=%s\\n' "$?"; [[ -R r ]]; printf 'ref=%s\\n' "$?"; r=changed; declare -p r; printf '<%s><%s>\\n' "$r" "\${a[5]}"; }; f`,
    'unset=0\nref=1\ndeclare -- r="changed"\n<changed><other>\n'],
  ["global removal ordering", `a=([5]=other); declare -n r='a[5]' link=r; declare +n link+=changed; printf 'declare=%s\\n' "$?"; declare -p r link; printf '<%s><%s><%s>\\n' "$r" "$link" "\${a[5]}"`,
    'declare=0\ndeclare -- r="a[5]"\ndeclare -n link="r"\n<a[5]><a[5]><otherchanged>\n'],
  ["global element reference in a function", `a=([5]=other); declare -n r='a[5]' link=r; f(){ declare +n link; link=changed; declare -p r link; printf '<%s><%s><%s>\\n' "$r" "$link" "\${a[5]}"; }; f`,
    'declare -n r="a[5]"\ndeclare -- link="changed"\n<other><changed><other>\n'],
  ["local bridge to a global element reference", `a=([5]=other); declare -n r='a[5]'; f(){ local -n link=r; declare +n link; link=changed; declare -p r link; printf '<%s><%s><%s>\\n' "$r" "$link" "\${a[5]}"; }; f`,
    'declare -n r="a[5]"\ndeclare -- link="changed"\n<other><changed><other>\n'],
  ["caller element reference", `a=([5]=other); g(){ declare +n r; r=changed; declare -p r; }; f(){ local -n r='a[5]'; g; printf '<%s><%s>\\n' "$r" "\${a[5]}"; }; f`,
    'declare -- r="changed"\n<other><other>\n'],
] as const) check(`local +n control: ${label}`, source, stdout);
