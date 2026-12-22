import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash behavior: local - restores these two shopt flags, but
// ordinary shopt changes (such as nullglob) remain visible to the caller.
for (const [name, options, body, inherited] of [
  ["disabled in helper", "shopt -s inherit_errexit", "local -; shopt -u inherit_errexit", true],
  ["enabled in helper", "shopt -u inherit_errexit", "local -; shopt -s inherit_errexit", false],
  ["without local", "shopt -s inherit_errexit", "shopt -u inherit_errexit", false],
  ["unchanged in helper", "shopt -s inherit_errexit", "local -; true", true],
  ["explicit return", "shopt -s inherit_errexit", "local -; shopt -u inherit_errexit; return 7", true],
  ["nested helper", "shopt -s inherit_errexit", "local -; shopt -u inherit_errexit; g() { local -; shopt -s inherit_errexit; }; g; if shopt -q inherit_errexit; then echo leaked; fi", true],
] as const) {
  test(`local - restores inherit_errexit: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${options}; f() { ${body}; }; f; shopt -q inherit_errexit; echo option-$?; set -e; v=$(false; echo stale); echo published-$v`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], inherited ? ["option-0\n", "", 1] : ["option-1\npublished-stale\n", "", 0]);
    assert.equal(result.state?.options?.inherit_errexit ?? false, inherited);
  });
}

for (const [option, initiallyEnabled, restored] of [
  ["expand_aliases", true, true],
  ["expand_aliases", false, false],
  ["nullglob", true, false],
  ["nullglob", false, true],
] as const) {
  test(`local - ${option} initially ${initiallyEnabled ? "enabled" : "disabled"}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());

    const result = await shell.exec(`shopt -${initiallyEnabled ? "s" : "u"} ${option}; f() { local -; shopt -${initiallyEnabled ? "u" : "s"} ${option}; }; f; shopt -q ${option}`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", restored ? 0 : 1]);
    assert.equal(result.state?.options?.[option] ?? false, restored);
  });
}

test("local - restores shopt overrides after restoring POSIX mode", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());

  const result = await shell.exec("set -o posix; shopt -u inherit_errexit expand_aliases; f() { local -; set +o posix; }; f; shopt -q inherit_errexit expand_aliases", { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 1]);
  assert.equal(result.state?.options?.posix, true);
  assert.equal(result.state?.options?.inherit_errexit ?? false, false);
  assert.equal(result.state?.options?.expand_aliases ?? false, false);
});
