import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls uses environment defaults, localized dates and birth timestamps", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  context.mock.method(Date, "now", () => 1000);
  for (const name of ["a b", "c", "d"]) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    await setattrFusePath(fs, `/d/${name}`, { mtimeNs: 1577934245000000000n });
  }
  const shell = new Shell({ fs, env: { LC_COLLATE: "C", TZ: "UTC" } }).use(lsCommands());
  context.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["TIME_STYLE=+%s ls -ln /d/c", "-rw-rw-rw- 1 0 0 0 1577934245 /d/c\n"],
    ["LC_TIME=de_DE.UTF-8 TIME_STYLE=+%B ls -ln /d/c", "-rw-rw-rw- 1 0 0 0 Januar /d/c\n"],
    ["QUOTING_STYLE=shell ls /d", "'a b'\nc\nd\n"],
    ["COLUMNS=5 ls -m /d", "a b,\nc, d\n"],
    ["COLUMNS=5 ls -mw80 /d", "a b, c, d\n"],
    ["LC_TIME=C TIME_STYLE=posix-long-iso ls -ln /d/c", "-rw-rw-rw- 1 0 0 0 Jan  2  2020 /d/c\n"],
    ["ls -ln --time=creation --time-style=+%s /d/c", "-rw-rw-rw- 1 0 0 0 1 /d/c\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout, command);
  }
});
