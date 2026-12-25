import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { fixture, run } from "./helpers.js";

const bytes = (text: string) => new TextEncoder().encode(text);

// Recorded GNU coreutils 9.7 and NativeOnly Rust behavior: rejected directory
// hard links leave the destination untouched, including forced replacements.
for (const flags of [[], ["-f"], ["-i"], ["-b"], ["-fb"], ["-Lf"]]) {
  test(`ln ${flags.join(" ")} preserves an existing file when the source is a directory`, async context => {
    const fs = await fixture({ b: "KEEP", "b~": "BACKUP" });
    context.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/d", { mode: 0o755 });
    await setattrFusePath(fs, "/work/b", { mode: 0o644 });
    await symlinkFusePath(fs, "d", "/work/source-link");
    const before = await statFusePath(fs, "/work/b");
    const entries = await readFuseDirectory(fs, "/work");
    const result = await run("ln", [...flags, flags.includes("-Lf") ? "source-link" : "d", "b"], {
      fs, stdin: "y\n", commands: filesystemCommands(),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(await statFusePath(fs, "/work/b"), before);
    assert.deepEqual(await readFuseFile(fs, "/work/b"), bytes("KEEP"));
    assert.deepEqual(await readFuseFile(fs, "/work/b~"), bytes("BACKUP"));
    assert.deepEqual(await readFuseDirectory(fs, "/work"), entries);
  });
}

for (const flag of ["-f", "-i"]) {
  test(`ln ${flag} directory rejection retains destination aliases and an open reader`, async context => {
    const fs = await fixture({ b: "KEEP" });
    context.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/d");
    await linkFusePath(fs, "/work/b", "/work/alias");
    const original = await statFusePath(fs, "/work/b");
    const entry = await fs.lookup(fs.root, bytes("work"));
    const destination = await fs.lookup(entry.ino, bytes("b"));
    const handle = await fs.open(destination.ino, { access: "read" });
    try {
      const result = await run("ln", [flag, "d", "b"], { fs, stdin: "y\n", commands: filesystemCommands() });
      assert.equal(result.exitCode, 1);
      assert.deepEqual(await statFusePath(fs, "/work/b"), original);
      assert.deepEqual(await statFusePath(fs, "/work/alias"), original);
      assert.deepEqual(await readFuseFile(fs, "/work/b"), bytes("KEEP"));
      assert.deepEqual(await readFuseFile(fs, "/work/alias"), bytes("KEEP"));
      assert.deepEqual(await fs.read(destination.ino, handle, 0n, 4), bytes("KEEP"));
      const retained = await fs.lookup(entry.ino, bytes("b"));
      try { assert.equal(await fs.sameInode!(retained.ino, destination.ino), true); }
      finally { await fs.forget(retained.ino, 1); }
    } finally {
      await fs.release(destination.ino, handle);
      await fs.forget(destination.ino, 1);
      await fs.forget(entry.ino, 1);
    }
  });
}

for (const flag of ["-sf", "-sbf", "-Pf"]) {
  test(`ln ${flag} still permits a symbolic link to a directory`, async context => {
    const fs = await fixture({ b: "KEEP" });
    context.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/d");
    await symlinkFusePath(fs, "d", "/work/source-link");
    const result = await run("ln", [flag, flag === "-Pf" ? "source-link" : "d", "b"], {
      fs, commands: filesystemCommands(),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(await readlinkFusePath(fs, "/work/b"), "d");
    if (flag === "-sbf") assert.deepEqual(await readFuseFile(fs, "/work/b~"), bytes("KEEP"));
    else await assert.rejects(statFusePath(fs, "/work/b~"), { code: "ENOENT" });
  });
}
