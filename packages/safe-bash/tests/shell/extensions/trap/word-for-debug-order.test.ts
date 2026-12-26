import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash expectations; CI does not invoke a host shell.
const cases = [
  ["plain",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a b c; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<a>\nD:<b>\nend:<c>\n"],
  ["unset",
    "unset i; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a b; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<unset>\nD:<a>\nend:<b>\n"],
  ["empty",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in ; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "end:<old>\n"],
  ["single",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nend:<a>\n"],
  ["body-mutation",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a b c; do i=body; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<body>\nD:<body>\nend:<body>\n"],
  ["quoted",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in 'a b' '' c; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<a b>\nD:<>\nend:<c>\n"],
  ["brace",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in {1..3}; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<1>\nD:<2>\nend:<3>\n"],
  ["nameref",
    "x=old; declare -n i=x; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a b; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<unset>\nend:<unset>\n"],
  ["array",
    "i=(old tail); trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"${i-unset}\";; esac' DEBUG; for i in a b; do :; done; trap - DEBUG; printf 'end:<%s>\\n' \"${i-unset}\"",
    "D:<old>\nD:<a>\nend:<b>\n"],
  ["handler-mutates",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) i=from_trap;; esac' DEBUG; for i in a b; do printf 'body:<%s>\\n' \"$i\"; done; trap - DEBUG; printf 'end:<%s>\\n' \"$i\"",
    "body:<a>\nbody:<b>\nend:<b>\n"],
  ["handler-mutates-nameref",
    "x=old; declare -n i=x; trap 'case $BASH_COMMAND in \"for \"*) i=from_trap;; esac' DEBUG; for i in a b; do printf 'body:<%s>\\n' \"$x\"; done; trap - DEBUG; printf 'end:<%s>\\n' \"$x\"",
    "body:<from_trap>\nbody:<from_trap>\nend:<from_trap>\n"],
  ["traced-function-local",
    "set -T; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"$i\";; esac' DEBUG; f(){ local i=old; for i in a b; do :; done; printf 'end:<%s>\\n' \"$i\"; }; f; trap - DEBUG",
    "D:<old>\nD:<a>\nend:<b>\n"],
  ["extdebug skips assignment and body",
    "i=old; shopt -s extdebug; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"$i\"; false;; esac' DEBUG; for i in a b; do printf 'body:<%s>\\n' \"$i\"; done; trap - DEBUG; printf 'end:<%s>\\n' \"$i\"",
    "D:<old>\nD:<old>\nend:<old>\n"],
  ["extdebug skips only the first iteration",
    "i=old; hits=0; shopt -s extdebug; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"$i\"; ((hits+=1)); ((hits != 1));; esac' DEBUG; for i in a b; do printf 'body:<%s>\\n' \"$i\"; done; trap - DEBUG; printf 'end:<%s>\\n' \"$i\"",
    "D:<old>\nD:<old>\nbody:<b>\nend:<b>\n"],
  ["handler removes itself before assignment",
    "i=old; trap 'case $BASH_COMMAND in \"for \"*) printf \"D:<%s>\\n\" \"$i\"; i=trap; trap - DEBUG;; esac' DEBUG; for i in a b; do printf 'body:<%s>\\n' \"$i\"; done",
    "D:<old>\nbody:<a>\nbody:<b>\n"],
] as const;

for (const [name, source, stdout] of cases) {
  test(`word-list for DEBUG order: ${name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
