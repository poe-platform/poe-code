import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry } from "../../src/contracts/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { executionCommands } from "../../src/commands/execution.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

for (const entry of [
  { command: "sh -c 'exit 255' child", input: "one two", stdout: "", stderr: "xargs: sh: exited with status 255; aborting\n", status: 124 },
  { command: "sh -c 'echo child-message >&2; exit 255' child", input: "one two", stdout: "", stderr: "child-message\nxargs: sh: exited with status 255; aborting\n", status: 124 },
  { command: 'sh -c \'echo "$1"; exit "$1"\' child', input: "0 255 0", stdout: "0\n255\n", stderr: "xargs: sh: exited with status 255; aborting\n", status: 124 },
  ...[0, 1, 125, 126, 127, 254].map(status => ({ command: 'sh -c \'echo "$1"; exit "$1"\' child', input: `0 ${status} 0`, stdout: `0\n${status}\n0\n`, stderr: "", status: status === 0 ? 0 : 123 })),
]) test(`xargs child status and diagnostic: ${entry.command}, input ${entry.input}`, async () => {
  const commands = new CommandRegistry([
    ...basicCommands().filter(command => command.name === "echo"),
    ...executionCommands(() => { throw new Error("Expected shell invocation"); }).filter(command => command.name === "xargs"),
  ]);
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands });
  try {
    const result = await shell.exec(`xargs -n1 ${entry.command}`, { stdin: entry.input });
    assert.equal(result.exitCode, entry.status);
    assert.equal(result.stdout, entry.stdout);
    assert.equal(result.stderr, entry.stderr);
  } finally { await shell.dispose(); }
});
