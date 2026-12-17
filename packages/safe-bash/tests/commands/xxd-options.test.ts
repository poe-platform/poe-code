import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("published xxd exposes information commands and lazy option spellings", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("abcd"));
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  const shell = new Shell({ fs, cwd: "/" }).use(xxdCommands());
  try {
    const help = await shell.exec("xxd --help missing output");
    assert.equal(help.exitCode, 1);
    assert.equal(help.stdout, "");
    assert.ok(help.stderr.startsWith("Usage:\n       xxd [options] [infile [outfile]]\n"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
    const version = await shell.exec("xxd --version");
    assert.equal(version.exitCode, 0);
    assert.equal(version.stdout, "");
    assert.equal(version.stderr, "xxd 2026-06-16 by Juergen Weigert et al.\n");
    const plain = await shell.exec("xxd --plain input | xxd --revert --plain");
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.equal(plain.stdout, "abcd");
    assert.equal(plain.stderr, "");
    const ebcdic = await shell.exec("xxd -EBCDIC input");
    assert.equal(ebcdic.exitCode, 0, ebcdic.stderr);
    assert.equal(ebcdic.stdout, "00000000: 6162 6364                                /...\n");
    assert.equal(ebcdic.stderr, "");
  } finally {
    await shell.dispose();
  }
});
