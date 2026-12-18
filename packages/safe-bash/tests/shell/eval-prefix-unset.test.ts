import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. Removing an eval prefix exposes the
// previous binding immediately; subsequent writes belong to that binding.
for (const [name, source, stdout, value, exitCode = 0] of [
  ["function lookup", 'x=old; f(){ unset x; echo "${x-missing}"; }; x=temp eval f', "old\n", "old"],
  ["write after unset", 'x=old; f(){ unset x; x=changed; }; x=temp eval f', "", "changed"],
  ["unset in eval itself", 'x=old; x=temp eval \'unset x; echo "${x-missing}"; x=changed\'', "old\n", "changed"],
  ["nested eval", 'x=old; f(){ unset x; echo "$x"; }; x=outer eval \'x=inner eval f; echo "$x"\'; echo "$x"', "outer\nouter\nold\n", "old"],
  ["inner function prefix", 'x=old; f(){ unset x; echo "$x"; }; x=outer eval \'x=inner f; echo "$x"\'; echo "$x"', "outer\nouter\nold\n", "old"],
  ["restores integer attributes", 'declare -i x=7; f(){ unset x; x=2+3; echo "$x:${x@a}"; }; x=8 eval f', "5:i\n", "5"],
  ["return after unset", 'x=old; f(){ unset x; x=changed; return 3; }; x=temp eval f', "", "changed", 3],
  ["no outer binding", 'unset x; f(){ unset x; echo "${x-missing}"; x=changed; }; x=temp eval f', "missing\n", "changed"],
  ["caller local in eval itself", 'x=old; f(){ local x=local; x=temp eval \'unset x; echo "$x"; x=changed\'; echo "$x"; }; f; echo "$x"', "local\nchanged\nold\n", "old"],
  ["explicit function local", 'x=old; f(){ local x=local; unset x; echo "${x-missing}"; }; x=temp eval f', "missing\n", "old"],
  ["caller local under eval", 'x=old; f(){ local x=local; x=temp eval g; echo "$x"; }; g(){ unset x; echo "$x"; }; f', "local\nlocal\n", "old"],
  ["repeated unset", 'x=old; f(){ unset x; echo "${x-missing}"; unset x; echo "${x-missing}"; }; x=temp eval f', "old\nmissing\n", undefined],
  ["POSIX eval", 'set -o posix; x=old; f(){ unset x; echo "${x-missing}"; }; x=temp eval f', "old\n", "old"],
  ["direct function prefix", 'x=old; f(){ unset x; echo "${x-missing}"; }; x=temp f', "old\n", "old"],
  ["eval without prefix", 'x=old; f(){ unset x; echo "${x-missing}"; }; eval f', "missing\n", undefined],
] as const) {
  test(`eval prefix unset: ${name}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(source, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", exitCode]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables.x, value);
  });
}
