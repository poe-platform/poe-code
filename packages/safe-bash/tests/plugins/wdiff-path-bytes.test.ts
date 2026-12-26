import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { wdiffCommands } from "../../src/commands/wdiff/index.js";

test("published wdiff preserves filename bytes through Shell lookup and statistics", async () => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  delete fs.statChild; delete fs.statChildren; delete fs.readdirChild; delete fs.scanTree;
  const shell = new Shell({ fs, cwd: "/" }).use(wdiffCommands());
  try {
    for (const [name, contents] of [
      [Buffer.from("78ff", "hex"), "old words"], [Buffer.from("x�"), "WRONG DECOY"],
      [Buffer.from("new"), "new words"], [Buffer.from("64ff", "hex"), "-old words\n+new words\n"],
      [Buffer.from("d�"), "-WRONG\n+DECOY\n"],
    ] as const) {
      const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
      await writeFuseFile(fs, path, Buffer.from(contents));
      assert.deepEqual(await readFuseFile(fs, path), new Uint8Array(Buffer.from(contents)));
    }
    // GNU wdiff 1.2.2, LC_ALL=C. Assert the public byte result, including labels.
    for (const [script, expected] of [
      ["wdiff $'x\\xff' new", Buffer.from("[-old-]{+new+} words")],
      ["wdiff new $'/x\\xff'", Buffer.from("[-new-]{+old+} words")],
      ["wdiff -s123 -- $'x\\xff' new", Buffer.concat([
        Buffer.from("78ff", "hex"), Buffer.from(": 2 words  1 50% common  0 0% deleted  1 50% changed\nnew: 2 words  1 50% common  0 0% inserted  1 50% changed\n"),
      ])],
      ["wdiff -d $'d\\xff'", Buffer.from("[-old-]{+new+} words\n")],
      ["wdiff 'x�' new", Buffer.from("[-WRONG DECOY-]{+new words+}")],
    ] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 1, script);
      assert.equal(result.stderr, "", script);
      assert.deepEqual(Buffer.from(result.stdoutBytes), expected, script);
    }
  } finally { await shell.dispose(); }
});
