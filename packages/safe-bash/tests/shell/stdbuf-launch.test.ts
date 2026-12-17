import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { stdbufCommands } from "../../src/commands/stdbuf/index.js";
import { setup } from "./helpers.js";

// GNU coreutils stdbuf, LC_ALL=C; virtual commands never execute on the host.
for (const [command, exitCode, reason] of [
  ["missing-command", 127, "No such file or directory"],
  ["/missing-command", 127, "No such file or directory"],
  ["/directory", 126, "Permission denied"],
  ["/not-executable", 126, "Permission denied"],
] as const) test(`stdbuf reports launch failure for ${command}`, async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  shell.use(stdbufCommands());
  await mkdirFusePath(fs, "/directory");
  await writeFuseFile(fs, "/not-executable", new TextEncoder().encode("echo must-not-run\n"));
  const result = await shell.exec(`LC_ALL=C stdbuf -oL ${command}`);
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `stdbuf: failed to run command '${command}': ${reason}\n`);
});

for (const exitCode of [0, 126, 127]) test(`stdbuf preserves executed child output and status ${exitCode}`, async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  shell.use(stdbufCommands());
  commands.register({ name: "child", async execute(context) {
    await context.stdout.write(Uint8Array.of(255, 0, 10));
    await context.stderr.write(new TextEncoder().encode("child: command not found\n"));
    return { exitCode };
  } });
  const result = await shell.exec("stdbuf -oL child");
  assert.equal(result.exitCode, exitCode);
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 0, 10));
  assert.equal(result.stderr, "child: command not found\n");
});


test("stdbuf launch diagnostics honor stderr redirection", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  shell.use(stdbufCommands());
  const result = await shell.exec("stdbuf -oL missing-command 2>/errors");
  assert.equal(result.exitCode, 127);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/errors")),
    "stdbuf: failed to run command 'missing-command': No such file or directory\n");
});
