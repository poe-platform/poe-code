import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 output, LC_ALL=C.UTF-8; no host shell is used in CI.
function check(label: string, source: string, stdout: string): void {
  test(label, async context => {
    const { shell, commands, fs } = setup({ env: { LC_ALL: "C.UTF-8" } });
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    const result = await shell.exec(source);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode },
      { stdout, stderr: "", status: 0 });
  });
}

check("global nameref assignment preserves the local target",
  `record=global; other=alternate; declare -n ref=record; f(){ local record=local; local other=localother; declare -g ref=changed; printf "inside\\n"; printf '<%s>\\n' "$record" "$other" "$ref"; declare -p ref; }; f; printf "after\\n"; printf '<%s>\\n' "$record" "$other" "$ref"; declare -p ref`,
  'inside\n<local>\n<localother>\n<local>\ndeclare -n ref="record"\nafter\n<changed>\n<alternate>\n<changed>\ndeclare -n ref="record"\n');

for (const [flags, assignment, global, removed] of [
  ["", "=changed", "changed", false],
  ["", "+=tail", "globaltail", false],
  ["+n", "=changed", "changed", true],
  ["+n", "+=tail", "globaltail", true],
  ["+n", "", "global", true],
] as const) {
  const refDeclaration = `declare ${removed ? "--" : "-n"} ref="record"\n`;
  for (const shadowReference of [false, true]) {
    check(`global nameref ${flags} ref${assignment}, shadow reference=${shadowReference}`,
      `record=global; other=alternate; declare -n ref=record;
f(){ local record=local other=localother; ${shadowReference ? "local -n ref=other;" : ""}
declare -g ${flags} ref${assignment}; printf 'status=%s\\n' "$?";
printf '<%s>\\n' "$record" "$other" "$ref"; declare -p record other ref; };
f; printf 'after\\n'; printf '<%s>\\n' "$record" "$other" "$ref"; declare -p record other ref`,
      `status=0\n<local>\n<localother>\n<${shadowReference ? "localother" : removed ? "record" : "local"}>\n` +
      'declare -- record="local"\ndeclare -- other="localother"\n' +
      (shadowReference ? 'declare -n ref="other"\n' : refDeclaration) +
      `after\n<${global}>\n<alternate>\n<${removed ? "record" : global}>\n` +
      `declare -- record="${global}"\ndeclare -- other="alternate"\n${refDeclaration}`);
  }

  check(`nested global chain ${flags} link${assignment} restores both local scopes`,
    `record=global; other=alternate; declare -n ref=record link=ref;
inner(){ local record=inner other=innerother; local -n ref=other;
declare -g ${flags} link${assignment}; printf 'status=%s\\n' "$?";
printf '<%s>\\n' "$record" "$other" "$ref" "$link"; declare -p record other ref link; }
outer(){ local record=outer other=outerother; local -n ref=other; inner;
printf 'outer\\n'; printf '<%s>\\n' "$record" "$other" "$ref" "$link"; declare -p record other ref link; }
outer; printf 'after\\n'; printf '<%s>\\n' "$record" "$other" "$ref" "$link"; declare -p record other ref link`,
    'status=0\n<inner>\n<innerother>\n<innerother>\n<innerother>\n' +
    'declare -- record="inner"\ndeclare -- other="innerother"\ndeclare -n ref="other"\ndeclare -n link="ref"\n' +
    'outer\n<outer>\n<outerother>\n<outerother>\n<outerother>\n' +
    'declare -- record="outer"\ndeclare -- other="outerother"\ndeclare -n ref="other"\ndeclare -n link="ref"\n' +
    `after\n<${global}>\n<alternate>\n<${removed ? "record" : global}>\n<${removed ? "record" : global}>\n` +
    `declare -- record="${global}"\ndeclare -- other="alternate"\n${refDeclaration}declare -n link="ref"\n`);
}

for (const [operation, local, global] of [
  ["declare -g record=changed", "local", "changed"],
  ["ref=changed", "changed", "global"],
  ["printf -v ref %s changed", "changed", "global"],
] as const) {
  check(`global nameref control: ${operation}`,
    `record=global; declare -n ref=record; f(){ local record=local; ${operation}; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
    `status=0\ndeclare -- record="${local}"\ndeclare -n ref="record"\ndeclare -- record="${global}"\ndeclare -n ref="record"\n`);
}

check("unshadowed global nameref append",
  `record=global; declare -n ref=record; f(){ declare -g ref+=tail; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -- record="globaltail"\ndeclare -n ref="record"\ndeclare -- record="globaltail"\ndeclare -n ref="record"\n');

for (const flags of ["", "+n"]) {
  const refDeclaration = `declare ${flags ? "--" : "-n"} ref="record[1]"\n`;
  check(`global element nameref ${flags} keeps visible array assignment`,
    `record=(global tail); declare -n ref='record[1]'; f(){ local record=(local localtail); declare -g ${flags} ref+=changed; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
    `status=0\ndeclare -a record=([0]="local" [1]="localtailchanged")\n${refDeclaration}declare -a record=([0]="global" [1]="tail")\n${refDeclaration}`);
}

check("global scalar-form array nameref keeps visible array assignment",
  `record=(global tail); declare -n ref=record; f(){ local record=local; declare -gu ref=changed; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -a record=([0]="changed")\ndeclare -n ref="record"\ndeclare -au record=([0]="global" [1]="tail")\ndeclare -n ref="record"\n');

check("global nameref compound assignment keeps visible target",
  `record=global; declare -n ref=record; f(){ local record=local; declare -g ref=(changed); printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -a record=([0]="changed")\ndeclare -n ref="record"\ndeclare -- record="global"\ndeclare -n ref="record"\n');

check("global nameref operands restore readonly local attributes between writes",
  `record=global; declare -n ref=record; f(){ local -ru record=local; declare -g ref=changed ref+=tail; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -ru record="LOCAL"\ndeclare -n ref="record"\ndeclare -- record="changedtail"\ndeclare -n ref="record"\n');

check("global nameref creates an absent target behind a local",
  `declare -n ref=record; f(){ local record=local; declare -g ref=changed; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -- record="local"\ndeclare -n ref="record"\ndeclare -- record="changed"\ndeclare -n ref="record"\n');

check("global nameref append uses global integer attributes",
  `declare -i record=10; declare -n ref=record; f(){ local -u record=local; declare -g ref+=2; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -u record="LOCAL"\ndeclare -n ref="record"\ndeclare -i record="12"\ndeclare -n ref="record"\n');

for (const flags of ["", "+n"]) {
  const refDeclaration = `declare ${flags ? "--" : "-n"} ref="record"\n`;
  check(`global indexed nameref declaration ${flags} promotes the global and writes the local`,
    `record=global; declare -n ref=record; f(){ local record=local; declare -ga ${flags} ref=changed; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
    `status=0\ndeclare -a record=([0]="changed")\n${refDeclaration}declare -a record=([0]="global")\n${refDeclaration}`);
}

check("global associative nameref declaration assigns the global",
  `record=global; declare -n ref=record; f(){ local record=local; declare -gA ref=changed; printf 'status=%s\\n' "$?"; declare -p record ref; }; f; declare -p record ref`,
  'status=0\ndeclare -- record="local"\ndeclare -n ref="record"\ndeclare -A record=([0]="changed" )\ndeclare -n ref="record"\n');
