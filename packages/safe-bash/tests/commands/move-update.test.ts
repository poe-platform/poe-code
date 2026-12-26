import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../src/fs/mount/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "mv");

for (const policy of ["older", "none", "all", "none-fail"]) {
  for (const targetTime of [undefined, 1n, 2n, 3n]) {
    test(`mv --update=${policy} with destination mtime ${targetTime}`, async () => {
      const fs = await fixture({ source: "source", ...(targetTime === undefined ? {} : { target: "target" }) });
      try {
        await setattrFusePath(fs, "/work/source", { mtimeNs: 2n });
        if (targetTime !== undefined) await setattrFusePath(fs, "/work/target", { mtimeNs: targetTime });
        const result = await run("mv", [`--update=${policy}`, "-v", "source", "target"], { fs, commands });
        const skipped = targetTime !== undefined && (policy === "none" || policy === "none-fail" || policy === "older" && targetTime >= 2n);
        assert.equal(result.exitCode, skipped && policy === "none-fail" ? 1 : 0, result.stderr);
        assert.equal(result.stderr, skipped && policy === "none-fail" ? "mv: not replacing 'target'\n" : "");
        assert.equal(result.stdout, skipped ? "" : "renamed 'source' -> 'target'\n");
        assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), skipped ? "target" : "source");
        if (skipped) assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "source");
        else await assert.rejects(statFusePath(fs, "/work/source"), { code: "ENOENT" });
      } finally { await fs.destroy(); }
    });
  }
}

for (const args of [
  ["-u", "--update=all"], ["--update=none", "--update=all"],
  ["--update=all", "-u"], ["--update=all", "--update"],
  ["--update=none", "-vu"], ["--up=older"], ["-u"], ["--update"],
]) {
  test(`mv applies update options in order: ${args.join(" ")}`, async () => {
    const fs = await fixture({ source: "source", target: "target" });
    try {
      await setattrFusePath(fs, "/work/source", { mtimeNs: 1n });
      await setattrFusePath(fs, "/work/target", { mtimeNs: 2n });
      const result = await run("mv", [...args, "source", "target"], { fs, commands });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const skipped = args.at(-1) !== "--update=all";
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), skipped ? "target" : "source");
      if (skipped) assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "source");
      else await assert.rejects(statFusePath(fs, "/work/source"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}

test("shell mv accepts an explicit policy and leaves option-like operands after -- intact", async () => {
  const fs = await fixture({ "--update=none": "source" });
  const shell = new Shell({ fs, cwd: "/work" });
  shell.register(commands[0]!);
  try {
    const result = await shell.exec("mv --update=older -- --update=none target");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "source");
    await assert.rejects(statFusePath(fs, "/work/--update=none"), { code: "ENOENT" });
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const policy of ["older", "all"]) {
  for (const newer of [false, true]) {
    test(`cross-device mv --update=${policy} rechecks timestamps after EXDEV: newer=${newer}`, async () => {
      const source = createMemoryFuseFileSystem(), destination = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
      const fs = createMountFuseFileSystem([
        { path: "/", core: root, readOnly: false },
        { path: "/source", core: source, readOnly: false },
        { path: "/destination", core: destination, readOnly: false },
      ]);
      try {
        await writeFuseFile(source, "/file", Buffer.from("source"));
        await setattrFusePath(source, "/file", { mtimeNs: 2n });
        await writeFuseFile(destination, "/file", Buffer.from("target"));
        await setattrFusePath(destination, "/file", { mtimeNs: 1n });
        let renames = 0;
        fs.rename = async () => {
          renames++;
          await writeFuseFile(destination, "/file", Buffer.from("concurrent"));
          await setattrFusePath(destination, "/file", { mtimeNs: newer ? 3n : 1n });
          throw new FsError("EXDEV");
        };
        const result = await run("mv", [`--update=${policy}`, "/source/file", "/destination/file"], { fs, commands });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(renames, 1);
        const skipped = policy === "older" && newer;
        assert.equal(Buffer.from(await readFuseFile(destination, "/file")).toString(), skipped ? "concurrent" : "source");
        if (skipped) assert.equal(Buffer.from(await readFuseFile(source, "/file")).toString(), "source");
        else await assert.rejects(statFusePath(source, "/file"), { code: "ENOENT" });
      } finally { await fs.destroy(); await source.destroy(); await destination.destroy(); await root.destroy(); }
    });
  }
}

for (const option of ["--update=invalid", "--update="]) {
  test(`mv rejects ${option} before moving`, async () => {
    const fs = await fixture({ source: "source", target: "target" });
    try {
      const result = await run("mv", [option, "source", "target"], { fs, commands });
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /invalid argument.*update/u);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "source");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "target");
    } finally { await fs.destroy(); }
  });
}

for (const policy of ["none", "none-fail"]) {
  test(`mv --update=${policy} preserves a destination created during rename`, async () => {
    const fs = await fixture({ source: "source" });
    const rename = fs.rename!;
    fs.rename = async (parent, name, newParent, newName, options) => {
      assert.equal(options?.noReplace, true);
      await writeFuseFile(fs, "/work/target", Buffer.from("concurrent"));
      return rename(parent, name, newParent, newName, options);
    };
    try {
      const result = await run("mv", [`--update=${policy}`, "-v", "source", "target"], { fs, commands });
      assert.equal(result.exitCode, policy === "none-fail" ? 1 : 0, result.stderr);
      assert.equal(result.stderr, policy === "none-fail" ? "mv: not replacing 'target'\n" : "");
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "source");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "concurrent");
    } finally { await fs.destroy(); }
  });
}
