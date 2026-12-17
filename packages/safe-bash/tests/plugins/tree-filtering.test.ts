import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { treeCommands } from "../../src/commands/tree/index.js";

test("published tree filters virtual repositories through the shell and substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(treeCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  for (const path of ["/work/src", "/work/cache", "/work/empty"]) await mkdirFusePath(fs, path, { recursive: true });
  for (const path of ["src/main.ts", "src/cache", "cache/generated.ts", "notes.txt"]) await writeFuseFile(fs, `/work/${path}`, new Uint8Array());
  await writeFuseFile(fs, "/work/.gitignore", new TextEncoder().encode("cache/\n"));
  await writeFuseFile(fs, "/work/.info", new TextEncoder().encode("src/*.ts\n\tSource file\n"));
  const result = await shell.exec("tree -Ji --gitignore --prune --info --ignore-case -P '*.TS' /work");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [
    { type: "directory", name: "/work", contents: [
      { type: "directory", name: "src", contents: [{ type: "file", name: "main.ts", info: "Source file" }] },
    ] },
    { type: "report", directories: 2, files: 1 },
  ]);
  const substitution = await shell.exec('printf "%s\\n" "$(tree -i --noreport --matchdirs --prune -I \'cache/\' -P \'src/\' /work)"');
  assert.deepEqual([substitution.exitCode, substitution.stdout, substitution.stderr], [
    0, "/work\nsrc\ncache\nmain.ts\n", "",
  ]);
});

test("tree directory errors retain their JSON contents shape through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs }).use(treeCommands());
  t.after(() => shell.dispose());
  fs.opendir = async () => { throw new Error("directory backend unavailable"); };
  const result = await shell.exec("tree -Ji --noreport /work");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "tree: /work: internal error\n");
  assert.deepEqual(JSON.parse(result.stdout), [
    { type: "directory", name: "/work", contents: [{ error: "internal error" }] },
  ]);
});
