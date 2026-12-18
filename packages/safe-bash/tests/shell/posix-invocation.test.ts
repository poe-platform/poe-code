import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: POSIX invocation enables inherit_errexit,
// so the failed substitution exits 1 without publishing or changing the file.
for (const [options, mode, inherited] of [
  ["--posix", "string", true],
  ["--posix", "stdin", true],
  ["--posix", "file", true],
  ["-o posix", "string", true],
  ["-eo posix", "string", true],
  ["", "string", false],
  ["--posix +o posix", "string", false],
  ["--posix +O inherit_errexit", "string", false],
] as const) {
  test(`POSIX invocation ${options || "default"} via ${mode}`, async t => {
    const { shell, fs } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    shell.register(basicCommands().find(command => command.name === "echo")!);
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const source = 'set -e; x=$(false; echo data); echo published; echo "$x" > /published';
    if (mode === "file") await writeFuseFile(fs, "/script", new TextEncoder().encode(source));
    const invocation = mode === "string" ? `bash ${options} -c '${source}'`
      : mode === "file" ? `bash ${options} /script` : `bash ${options} -s`;

    const result = await shell.exec(invocation, { stdin: mode === "stdin" ? source : undefined });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], inherited ? ["", "", 1] : ["published\n", "", 0]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), inherited ? "old\n" : "data\n");
  });
}

test("POSIX invocation initializes shared options without changing the parent", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`bash --posix -c 'shopt -oq posix && shopt -q inherit_errexit expand_aliases'; say "$?"; shopt -oq posix; say "$?"; shopt -q inherit_errexit; say "$?"; shopt -q expand_aliases; say "$?"`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["0\n1\n1\n1\n", "", 0]);
});
