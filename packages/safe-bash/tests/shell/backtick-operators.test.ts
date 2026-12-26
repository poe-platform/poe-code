import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3 results. Backticks defer these errors to the child;
// dollar substitutions retain their distinct outer parse-error behavior.
for (const token of [";;", ";&", ";;&", "&&", "||", "|", "&", ")"]) {
  for (const { name, source, stdout, line } of [
    { name: "quoted argument", source: 'printf "<%s>\\n" "`' + token + '`"; printf after', stdout: "<>\nafter", line: 1 },
    { name: "assignment status", source: 'x=`' + token + '`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "2:<>\n", line: 1 },
    { name: "skipped branch", source: 'false && x=`' + token + '`; printf after', stdout: "after", line: undefined },
    { name: "earlier child line", source: 'x=`printf prior\n' + token + '`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "2:<prior>\n", line: 3 },
    { name: "earlier child exit", source: 'x=`printf prior; exit 7\n' + token + '`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "7:<prior>\n", line: undefined },
  ]) {
    test(`backtick unexpected ${token}: ${name}`, async context => {
      const { shell, commands } = setup({ backgroundJobs: true });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) commands.register(command);
      const result = await shell.exec(source, { env: { LC_ALL: "C" } });
      const stderr = line === undefined ? ""
        : `shell: command substitution: line ${line}: syntax error near unexpected token \`${token}'\n`
          + `shell: command substitution: line ${line}: \`${token}'\n`;
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout, stderr });
    });
  }
}

for (const { name, source, stdout, diagnostic, exitCode } of [
  {
    name: "single semicolon", source: 'x=`;`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "2:<>\n", exitCode: 0,
    diagnostic: true,
  },
  {
    name: "dollar substitution", source: 'printf "<%s>\\n" "$(;;)"; printf after', stdout: "", exitCode: 127,
    diagnostic: true,
  },
  { name: "valid case", source: 'x=`case x in x) printf ok;; esac`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "0:<ok>\n", diagnostic: false, exitCode: 0 },
  { name: "valid background", source: 'x=`printf a & wait`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "0:<a>\n", diagnostic: false, exitCode: 0 },
  { name: "valid AND list", source: 'x=`true && printf ok`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "0:<ok>\n", diagnostic: false, exitCode: 0 },
  { name: "valid pipeline", source: 'x=`printf ok | cat`; printf "%s:<%s>\\n" "$?" "$x"', stdout: "0:<ok>\n", diagnostic: false, exitCode: 0 },
]) {
  test(`backtick operator control: ${name}`, async context => {
    const { shell, commands } = setup({ backgroundJobs: true });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    for (const command of streamCommands()) commands.register(command);
    const result = await shell.exec(source, { env: { LC_ALL: "C" } });
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, diagnostic: Boolean(result.stderr) }, { exitCode, stdout, diagnostic });
  });
}
