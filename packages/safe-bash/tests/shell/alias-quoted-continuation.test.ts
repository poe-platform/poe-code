import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21 and 5.3.0 outputs, with empty stderr and status 0.
for (const [name, source, stdout] of [
  ["plain next word", "wrap word", "<expanded>\n"],
  ["unquoted word stops", "wrap plain word", "<plain>\n<word>\n"],
  ["single quoted", "wrap 'plain' word", "<plain>\n<expanded>\n"],
  ["double quoted", 'wrap "plain" word', "<plain>\n<expanded>\n"],
  ["empty quoted", "wrap '' word", "<>\n<expanded>\n"],
  ["escaped word", "wrap \\plain word", "<plain>\n<expanded>\n"],
  ["partly quoted", 'wrap p"lain" word', "<plain>\n<expanded>\n"],
  ["quoted variable", 'wrap "$v" word', "<variable>\n<expanded>\n"],
  ["unquoted variable stops", "wrap $v word", "<variable>\n<word>\n"],
  ["multiple quoted words", 'wrap "one" \'two\' word tail', "<one>\n<two>\n<expanded>\n<tail>\n"],
  ["quoted alias name", "wrap 'word' word", "<word>\n<expanded>\n"],
  ["option stops", "wrap -- word", "<-->\n<word>\n"],
  ["output redirection", "wrap > output word\ncat output", "<word>\n"],
  ["input redirection", "printf data > input\nwrap < input word", "<word>\n"],
  ["chained aliases", 'alias outer="wrap "\nouter "plain" word', "<plain>\n<expanded>\n"],
  ["no trailing blank", 'alias wrap=show\nwrap "plain" word', "<plain>\n<word>\n"],
  ["printf format", "alias p='printf '\np '%s\\n' word", "expanded\n"],
] as const) {
  test(`trailing blank alias continuation: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    for (const command of [...basicCommands(), ...streamCommands()]) shell.register(command);
    context.after(() => shell.dispose());

    const result = await shell.exec(`shopt -s expand_aliases
show() { printf '<%s>\\n' "$@"; }
v=variable
alias word=expanded tail=changed
alias wrap='show '
${source}
`, { stdin: "" });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", 0]);
  });
}
