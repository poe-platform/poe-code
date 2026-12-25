import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

test("public Shell rmdir preserves byte literals and variables relative to cwd", async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    rmdir: (parent, name, options) => memory.rmdir!(parent, key(name), options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  await mkdirFusePath(fs, "/work");
  const paths = [
    new BytePath(Buffer.concat([Buffer.from("/work/x"), Uint8Array.of(255)])),
    new BytePath(Buffer.concat([Buffer.from("/work/-x"), Uint8Array.of(254)])),
  ];
  for (const path of [...paths, "/work/x�", "/work/-x�", "/work/ascii", "/work/xé"]) await mkdirFusePath(fs, path);
  const shell = new Shell({ fs, cwd: "/work" }).use({
    name: "rmdir",
    setup({ commands }) { commands.register(filesystemCommands().find(command => command.name === "rmdir")!); },
  });
  t.after(async () => { await shell.dispose(); await memory.destroy(); });
  const result = await shell.exec("rmdir $'x\\xff'; name=$'-x\\xfe'; rmdir -- \"$name\"; rmdir ascii 'xé'");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  for (const path of [...paths, "/work/ascii", "/work/xé"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
  for (const path of ["/work/x�", "/work/-x�"]) assert.equal((await statFusePath(fs, path)).type, "directory");
});
