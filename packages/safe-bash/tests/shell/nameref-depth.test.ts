import assert from "node:assert/strict";
import test from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { setup } from "./helpers.js";

function chain(depth: number, element = false): string {
  return (element ? "record=(original sibling);" : "record=original;") + Array.from({ length: depth }, (_, index) =>
    `declare -n r${index}='${index ? `r${index - 1}` : element ? "record[0]" : "record"}';`).join("");
}

for (const [label, action, stdout, exitCode] of [
  ["arithmetic read", 'printf "%s\\n" "$((r8))"', "0\nstatus=0\n", 0],
  ["arithmetic write", "((r8+=1))", "status=0\n", 0],
  ["printf destination", "printf -v r8 %s changed", "status=1\n", 0],
  ["read destination", "read r8 <<< changed", "status=1\n", 0],
  ["variable presence", "[[ -v r8 ]]", "status=1\n", 0],
  ["default expansion", 'printf "%s\\n" "${r8-default}"', "default\nstatus=0\n", 0],
  ["reference attribute removal", "declare +n r8", "status=0\n", 0],
  ["indirect expansion", 'printf "%s\\n" "${!r8}"', "", 1],
] as const) {
  test(`nameref excessive depth: ${label}`, async context => {
    const { shell, commands, fs } = setup();
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    const session = shell.createSession();
    const result = await session.exec(chain(9) + action + '; printf "status=%s\\n" "$?";');
    assert.equal(result.stdout, stdout);
    assert.equal(result.exitCode, exitCode);
    const after = await session.exec('declare -p record r8');
    assert.equal(after.stdout, 'declare -- record="original"\ndeclare -n r8="r7"\n');
    assert.equal(after.exitCode, 0);
  });
}

// Recorded GNU Bash 5.2.21 stdout/status. Bash 5.3 also warns at excessive depth.
for (const depth of [7, 8, 9, 10]) {
  for (const element of [false, true]) {
    for (const operation of ["read", "write", "unset"] as const) {
      test(`nameref depth ${depth}, element=${element}: ${operation}`, async context => {
        const { shell, commands, fs } = setup();
        context.after(async () => { await shell.dispose(); await fs.destroy(); });
        commands.register(createPrintfCommand());
        const name = `r${depth - 1}`;
        const excessive = depth > 8;
        const action = operation === "read" ? `printf "<%s>\\n" "$${name}";`
          : operation === "write" ? `${name}=changed;printf "continued\\n";`
          : `unset ${name};printf "unset=%s\\n" "$?";`;
        const inspect = `printf "record=<%s>;ref=" "$record";[[ -R ${name} ]];printf "%s\\n" "$?";`;
        const session = shell.createSession();
        const result = await session.exec(chain(depth, element) + action + inspect);
        const value = !excessive && operation === "write" ? "changed" : !excessive && operation === "unset" ? "" : "original";
        const refStatus = excessive && operation === "unset" ? 1 : 0;
        const prefix = operation === "read" ? `<${excessive ? "" : "original"}>\n` : operation === "write" ? "continued\n" : "unset=0\n";
        assert.equal(result.stdout, excessive && operation === "write" ? "" : `${prefix}record=<${value}>;ref=${refStatus}\n`);
        assert.equal(result.exitCode, excessive && operation === "write" ? 1 : 0);
        assert.equal(result.stderr, "");
        const retained = await session.exec(inspect + (element ? 'printf "sibling=<%s>\\n" "${record[1]}";' : ""));
        assert.equal(retained.stdout, `record=<${value}>;ref=${refStatus}\n${element ? "sibling=<sibling>\n" : ""}`);
        assert.equal(retained.exitCode, 0);
      });
    }
  }
}

for (const [label, body, stdout] of [
  ["local target", 'local record=local; printf "<%s>\\n" "$r7" "$r8"; unset r8; [[ -R r8 ]]; printf "ref=%s;record=%s\\n" "$?" "$record";', "<local>\n<>\nref=1;record=local\n"],
  ["local reference", 'local -n r8=r7; unset r8; [[ -R r8 ]]; printf "ref=%s;record=%s\\n" "$?" "$record";', "ref=1;record=original\n"],
  ["shortened chain", 'local -n r4=record; r8=changed; printf "<%s>\\n" "$r8";', "<changed>\n"],
] as const) {
  test(`nameref depth restores ${label}`, async context => {
    const { shell, commands, fs } = setup();
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    const result = await shell.exec(chain(9) + `f(){ ${body} }; f; printf "after=<%s>/<%s>\\n" "$r7" "$r8"; [[ -R r8 ]]; printf "ref=%s\\n" "$?";`);
    const value = label === "shortened chain" ? "changed" : "original";
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, { stdout: `${stdout}after=<${value}>/<>\nref=${label === "local target" ? 1 : 0}\n`, stderr: "", exitCode: 0 });
  });
}

for (const element of [false, true]) {
  test(`failed deep nameref write restores local target, element=${element}`, async context => {
    const { shell, commands, fs } = setup();
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    const session = shell.createSession();
    const result = await session.exec(chain(9, element) + `f(){ local record=${element ? "(local tail)" : "local"}; r8=changed; printf 'inside\\n'; }; f; printf 'continued\\n';`);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 1);
    const after = await session.exec('printf "<%s>\\n" "$record" "${record[1]}"; [[ -R r8 ]]');
    assert.equal(after.stdout, `<original>\n<${element ? "sibling" : ""}>\n`);
    assert.equal(after.exitCode, 0);
  });
}

for (const depth of [8, 9]) {
  for (const [label, action, shallow, deep] of [
    ["integer declaration", "declare -i REF=42", 'declare -i record="42"\n', 'declare -- record="original"\n'],
    ["compound declaration", "declare -a REF=(a b)", 'declare -a record=([0]="a" [1]="b")\n', 'declare -- record="original"\n'],
    ["attributes", 'printf "<%s>\\n" "${REF@a}" "${REF@A}"', "<>\n<record='original'>\ndeclare -- record=\"original\"\n", '<>\n<>\ndeclare -- record="original"\n'],
  ] as const) {
    test(`nameref depth ${depth}: ${label}`, async context => {
      const { shell, commands, fs } = setup();
      context.after(async () => { await shell.dispose(); await fs.destroy(); });
      commands.register(createPrintfCommand());
      const name = `r${depth - 1}`;
      const result = await shell.exec(chain(depth) + action.replaceAll("REF", name) + `; declare -p record ${name};`);
      const reference = depth > 8 && label === "compound declaration" ? `declare -a ${name}=([0]="a" [1]="b")\n` : `declare -n ${name}="r${depth - 2}"\n`;
      assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, { stdout: (depth > 8 ? deep : shallow) + reference, stderr: "", exitCode: 0 });
    });
  }
}
