import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

// Losslessly map byte names onto the UTF-8-only memory backend.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    unlink: (parent, name, options) => memory.unlink!(parent, key(name), options),
    rmdir: (parent, name, options) => memory.rmdir!(parent, key(name), options),
    async readdir(...args) {
      const result = await memory.readdir(...args);
      return { ...result, entries: result.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  delete fs.readdirChild;
  delete fs.scanTree;
  return fs;
}

test("public Shell rm preserves literals and variables relative to cwd", async t => {
  const fs = fixture();
  await mkdirFusePath(fs, "/work");
  const paths = [
    new BytePath(Buffer.concat([Buffer.from("/work/x"), Uint8Array.of(255)])),
    new BytePath(Buffer.concat([Buffer.from("/work/-x"), Uint8Array.of(254)])),
  ];
  for (const path of [...paths, "/work/x�", "/work/-x�", "/work/ascii", "/work/xé", "/work/sentinel"]) {
    await writeFuseFile(fs, path, Buffer.from("contents"));
  }
  const shell = new Shell({ fs, cwd: "/work" }).use({
    name: "rm",
    setup({ commands }) { commands.register(filesystemCommands().find(command => command.name === "rm")!); },
  });
  t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
  const result = await shell.exec("rm $'x\\xff'; name=$'-x\\xfe'; rm -- \"$name\"; rm ascii 'xé'");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  for (const path of [...paths, "/work/ascii", "/work/xé"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
  for (const path of ["/work/x�", "/work/-x�", "/work/sentinel"]) assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), "contents");
});
