import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSha512sumCommand } from "../../src/commands/sha512sum/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sha512sum preserves reversed manifest filenames through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSha512sumCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const hash = "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e";
  for (const name of ["first", " second", "*second"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  await writeFuseFile(fs, "/manifest", new TextEncoder().encode(`${hash} first\n${hash}  second\n${hash} *second\n`));
  const result = await shell.exec("sha512sum --check --strict /manifest > /result");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "first: OK\n second: OK\n*second: OK\n");
});
