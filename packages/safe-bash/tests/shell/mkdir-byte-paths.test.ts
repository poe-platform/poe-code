import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

test("public Shell mkdir preserves byte literals and variables relative to cwd", async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, key(name), mode, options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  for (const path of ["/work/x�", "/work/-x�"]) await mkdirFusePath(fs, path, { recursive: true });
  const shell = new Shell({ fs, cwd: "/work" }).use({
    name: "mkdir",
    setup({ commands }) { commands.register(filesystemCommands().find(command => command.name === "mkdir")!); },
  });
  t.after(async () => { await shell.dispose(); await memory.destroy(); });
  for (const script of ["mkdir $'x\\xff'", "name=$'-x\\xfe'; mkdir -- \"$name\"", "mkdir ascii 'xé'"]) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  }
  for (const name of [Buffer.from([120, 255]), Buffer.from([45, 120, 254]), Buffer.from("ascii"), Buffer.from("xé")]) {
    assert.equal((await statFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/work/"), name])))).type, "directory");
  }
  for (const path of ["/work/x�", "/work/-x�"]) assert.equal((await statFusePath(fs, path)).type, "directory");
});
