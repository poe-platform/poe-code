import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSha1sumCommand } from "../../src/commands/sha1sum/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sha1sum preserves reversed manifest filenames through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSha1sumCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const hash = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
  for (const name of ["first", " second", "*second"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  await writeFuseFile(fs, "/manifest", new TextEncoder().encode(`${hash} first\n${hash}  second\n${hash} *second\n`));
  const result = await shell.exec("sha1sum --check --strict /manifest > /result");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "first: OK\n second: OK\n*second: OK\n");
});
