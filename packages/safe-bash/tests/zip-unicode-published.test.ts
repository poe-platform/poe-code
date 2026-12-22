import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { zipCommands } from "../src/commands/zip/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled ZIP Unicode listing leaves the archive absent", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" } }).use(zipCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/é😀.txt", new TextEncoder().encode("hello ordinary zip"));
  const result = await shell.exec("zip --show-unicode -0 archive.zip é😀.txt");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "Would Add/Update:\n  é😀.txt\nTotal 1 entries (18 bytes)\n");
  await assert.rejects(statFusePath(fs, "/archive.zip"), { code: "ENOENT" });
});

test("bundled ZIP Unicode escaping preserves the local creation display", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8", TZ: "UTC" } }).use(zipCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/é😀.txt", new TextEncoder().encode("hello ordinary zip"));
  const result = await shell.exec("zip --unicode=escape -0 archive.zip é😀.txt");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "  adding: é😀.txt (stored 0%)\n");
});
