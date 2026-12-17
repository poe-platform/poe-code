import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSha256sumCommand } from "../../src/commands/sha256sum/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sha256sum preserves reversed manifest filenames through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSha256sumCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  for (const name of ["first", " second", "*second"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  await writeFuseFile(fs, "/second", new TextEncoder().encode("wrong file"));
  await writeFuseFile(fs, "/manifest", new TextEncoder().encode(`${hash} first\n${hash}  second\n${hash} *second\n`));
  const result = await shell.exec("sha256sum --check --strict /manifest > /result");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), "first: OK\n second: OK\n*second: OK\n");
});
