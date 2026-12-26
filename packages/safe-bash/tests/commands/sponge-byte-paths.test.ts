import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/index.js";
import { spongeCommands } from "../../src/commands/sponge/index.js";

for (const publish of [false, true]) for (const neighbor of [false, true]) {
  test(`public Shell sponge preserves filename bytes (publish=${publish}, neighbor=${neighbor})`, async t => {
    const memory = createMemoryFuseFileSystem();
    const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
    const fs: FuseFileSystem = { ...memory,
      lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
      create: (parent, name, options) => memory.create!(parent, key(name), options),
      mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
      publish: (parent, name, source, options) => memory.publish!(parent, key(name), source, options),
    };
    delete fs.getpath;
    delete fs.statChild;
    delete fs.statChildren;
    if (!publish) delete fs.publish;
    await mkdirFusePath(fs, "/work");
    const shell = new Shell({ fs, cwd: "/work" }).use(spongeCommands());
    t.after(async () => { await shell.dispose(); await memory.destroy(); });
    for (const [name, operand] of [
      [Buffer.from([120, 255]), "$'x\\xff'"],
      [Buffer.from([45, 120, 254]), "$'-x\\xfe'"],
      [Buffer.from("ascii"), "ascii"],
      [Buffer.from("xé"), "'xé'"],
    ] as const) {
      const target = new BytePath(Buffer.concat([Buffer.from("/work/"), name]));
      const adjacent = `/work/${name.toString()}`;
      const raw = name.includes(255) || name.includes(254);
      if (raw && neighbor) await writeFuseFile(fs, adjacent, Buffer.from("unicode\n"));
      // Check creation, overwrite, and append through byte literals and variables.
      for (const [command, expected] of [
        [`sponge -- ${operand}`, "payload\n"],
        [`name=${operand}; sponge -- "$name"`, "payload\n"],
        [`sponge -a -- ${operand}`, "payload\npayload\n"],
      ]) {
        const result = await shell.exec(command!, { stdin: "payload\n" });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        assert.equal(Buffer.from(await readFuseFile(fs, target)).toString(), expected);
        if (raw && neighbor) assert.equal(Buffer.from(await readFuseFile(fs, adjacent)).toString(), "unicode\n");
        else if (raw) await assert.rejects(statFusePath(fs, adjacent), { code: "ENOENT" });
      }
    }
  });
}
