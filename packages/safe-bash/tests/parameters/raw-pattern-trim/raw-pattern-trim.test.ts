import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { basicCommands } from "../../../src/commands/basic.js";
import { streamCommands } from "../../../src/commands/streams.js";
import { CommandRegistry } from "../../../src/contracts/command.js";
import { cases } from "./cases.js";

for (const fixture of cases) test(`native raw trim ${fixture.locale} ${fixture.name}`, async () => {
  const filesystem = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: filesystem, env: { LC_ALL: fixture.locale }, commands: new CommandRegistry([...basicCommands(), ...streamCommands()]) });
  try {
    await writeFuseFile(filesystem, "/trim.sh", new TextEncoder().encode(fixture.script));
    const result = await shell.exec("sh /trim.sh");
    assert.equal(result.exitCode, fixture.status, result.stderr);
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), fixture.stdoutHex);
    assert.equal(Buffer.from(result.stderrBytes).toString("hex"), fixture.stderrHex);
  } finally { await shell.dispose(); }
});

test("saved command-substitution suffix trim preserves the original getopt operand bytes", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/raw-second", Uint8Array.of(97, 39, 255, 92, 10));
  await writeFuseFile(filesystem, "/trim.sh", new TextEncoder().encode('raw=$(cat raw-second; printf .)\nraw=${raw%.}\nprintf "%s" "$raw"\n'));
  const shell = new Shell({ fs: filesystem, env: { LC_ALL: "C" }, commands: new CommandRegistry([...basicCommands(), ...streamCommands()]) });
  try {
    const result = await shell.exec("sh /trim.sh");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(97, 39, 255, 92, 10));
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("raw pattern fragments form one UTF-8 pattern after expansion", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), env: { LC_ALL: "C.UTF-8" }, commands: new CommandRegistry(basicCommands()) });
  try {
    const result = await shell.exec('first=$\'\\303\'; second=$\'\\251\'; value=é; printf "<%s>" "${value#"$first$second"}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<>");
  } finally { await shell.dispose(); }
});
