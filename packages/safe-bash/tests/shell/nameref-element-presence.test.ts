import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrintfCommand } from "../../src/commands/printf/index.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 and 5.3.15 results, in default and POSIX modes.
// A name-only element nameref test is false without evaluating its selector;
// expanding the target name explicitly still evaluates that selector.
const cases = [
  ["computed present element", "record=(value); declare -n ref='record[i++]'", "ref", "1,0\n"],
  ["computed empty element", "record=(''); declare -n ref='record[i++]'", "ref", "1,0\n"],
  ["computed missing element", "record=(); declare -n ref='record[i++]'", "ref", "1,0\n"],
  ["literal indexed element", "record=(a b c); declare -n ref='record[1]'", "ref", "1,0\n"],
  ["literal associative element", "declare -A record=([key]=value); declare -n ref='record[key]'", "ref", "1,0\n"],
  ["empty associative element", "declare -A record=([key]=''); declare -n ref='record[key]'", "ref", "1,0\n"],
  ["missing associative element", "declare -A record; declare -n ref='record[key]'", "ref", "1,0\n"],
  ["chained element nameref", "record=(value); declare -n inner='record[i++]' ref=inner", "ref", "1,0\n"],
  ["scalar nameref", "record=value; declare -n ref=record", "ref", "0,0\n"],
  ["empty scalar nameref", "record=''; declare -n ref=record", "ref", "0,0\n"],
  ["missing scalar nameref", "declare -n ref=record", "ref", "1,0\n"],
  ["whole array nameref", "record=(value); declare -n ref=record", "ref", "0,0\n"],
  ["missing whole array element zero", "record=([1]=value); declare -n ref=record", "ref", "1,0\n"],
  ["explicit indirect selector", "record=(value); declare -n ref='record[i++]'", '"${!ref}"', "0,1\n"],
  ["explicit indirect empty element", "record=(''); declare -n ref='record[i++]'", '"${!ref}"', "0,1\n"],
  ["explicit indirect missing element", "record=(); declare -n ref='record[i++]'", '"${!ref}"', "1,1\n"],
  ["explicit associative selector", "declare -A record=([key]=''); declare -n ref='record[key]'", '"${!ref}"', "0,0\n"],
  ["direct array selector", "record=(value)", "'record[i++]'", "0,1\n"],
  ["whole array nameref selector", "record=(value); declare -n ref=record", "'ref[i++]'", "0,1\n"],
] as const;

for (const posix of [false, true]) {
  for (const form of ["[[", "test", "["]) {
    for (const [label, declarations, operand, stdout] of cases) {
      test(`${form} element nameref presence (${posix ? "POSIX" : "default"}): ${label}`, async context => {
        const { shell, commands, fs } = setup();
        context.after(async () => { await shell.dispose(); await fs.destroy(); });
        commands.register(createPrintfCommand());
        for (const command of predicateCommands()) commands.register(command);
        const predicate = `${form} -v ${operand}${form === "[[" ? " ]]" : form === "[" ? " ]" : ""}`;
        const result = await shell.exec(`${posix ? "set -o posix;" : ""} ${declarations}; i=0; ${predicate}; printf '%s,%s\\n' "$?" "$i"`);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
      });
    }
  }
}

// Recorded GNU Bash 5.2.21/5.3.15: an explicit selector on an element
// nameref evaluates only that selector, even for an associative target.
for (const form of ["[[", "test", "["]) {
  for (const [declaration, target] of [
    ["record=(zero one)", "record[0]"],
    ["record=(zero one)", "record[j++]"],
    ["declare -A record=([key]=zero [0]=one)", "record[key]"],
    ["declare -A record=([key]=zero [0]=one)", "record[$((j++))]"],
  ] as const) {
    for (const empty of [false, true]) {
      test(`${form} explicit element nameref selector: ${target}, empty=${empty}`, async context => {
        const { shell, commands, fs } = setup();
        context.after(async () => { await shell.dispose(); await fs.destroy(); });
        commands.register(createPrintfCommand());
        for (const command of predicateCommands()) commands.register(command);
        const selectors = ["0", "1", "i++", "$((i++))", "@", "*"];
        const checks = selectors.map(selector => {
          const predicate = `${form} -v 'ref[${selector}]'${form === "[[" ? " ]]" : form === "[" ? " ]" : ""}`;
          return `i=0; j=0; ${predicate}; printf '%s,%s,%s,%s\\n' "$?" "$i" "$j" "\${#record[@]}";`;
        }).join(" ");
        const result = await shell.exec(`${declaration}; ${empty ? "record=();" : ""} declare -n ref='${target}'; ${checks}`);
        assert.equal(result.stdout, selectors.map(selector => `1,${selector.includes("i++") ? 1 : 0},0,${empty ? 0 : 2}\n`).join(""));
        assert.equal(result.stderr, "");
        assert.equal(result.exitCode, 0);
      });
    }
  }

  test(`${form} chained element nameref evaluates the caller selector once per loop`, async context => {
    const { shell, commands, fs } = setup();
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    commands.register(createPrintfCommand());
    for (const command of predicateCommands()) commands.register(command);
    const predicate = `${form} -v 'ref[i++]'${form === "[[" ? " ]]" : form === "[" ? " ]" : ""}`;
    const result = await shell.exec(`record=(zero one); i=0; j=0; declare -n inner='record[j++]' ref=inner; for iteration in 1 2; do ${predicate}; printf '%s,%s,%s\\n' "$?" "$i" "$j"; done`);
    assert.equal(result.stdout, "1,1,0\n1,2,0\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
