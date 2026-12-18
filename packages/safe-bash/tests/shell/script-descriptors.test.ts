import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const [label, command, stdin, stdout] of [
  ["process substitution", `bash <(printf 'echo "$1"\\n') value`, "", "value\n"],
  ["stdin alias", "bash /dev/stdin value", 'echo "$0:$1:$#"\n', "/dev/stdin:value:1\n"],
  ["stdin descriptor", "bash /dev/fd/0 value", 'echo "$0:$1:$#"\n', "/dev/fd/0:value:1\n"],
  ["redirected file", `echo 'echo "$1"' >job; bash /dev/stdin value <job`, "", "value\n"],
  ["separate script and input", `bash /dev/fd/3 value 3< <(echo 'read line; echo "$1:$line"')`, "input\n", "value:input\n"],
] as const) {
  test(`bash runs a descriptor-backed script: ${label}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(command, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

for (const descriptor of ["/dev/stdin", "/dev/fd/0"]) {
  test(`bash rejects a closed script descriptor: ${descriptor}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`bash ${descriptor} 0<&-`);
    assert.equal(result.exitCode, 127);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`${descriptor}: No such file or directory`));
  });
}

test("bash bounds descriptor-backed script source", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxSourceBytes: 64 } }).use(standardCommands());
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("bash /dev/stdin", { stdin: "#".repeat(65) }),
    error => error instanceof ShellLimitError && error.limit === "maxSourceBytes");
});
