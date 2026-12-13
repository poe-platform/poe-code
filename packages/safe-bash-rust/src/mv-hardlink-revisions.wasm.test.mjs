import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError } from "@poe-code/safe-fs/contracts";
import {
  linkFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, writeFuseFile,
} from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

for (const engine of ["TypeScript", "Rust", "Rust native"]) {
  test(`${engine} mv backups preserve hard-link identities and reject same-name aliases`, async () => {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    const fs = engine === "TypeScript" ? createMemoryFuseFileSystem() : undefined;
    const shell = fs ? new Shell({fs, cwd: "/"}).use(agentCommands())
      : new RustWasmBash({cwd: "/", forceNative: engine === "Rust native"});
    const view = fs ?? shell.fs;
    try {
      await shell.exec(":");
      const initialNames = (await readFuseDirectory(view, "/")).map(e => Buffer.from(e.name).toString());
      // Repeat on the same filesystem to exercise reference and namespace cleanup.
      for (let round = 0; round < 2; round++) {
        for (const flags of ["-b", "-bv", "--backup=numbered"]) {
          for (const sameInode of [true, false]) {
            assert.equal((await shell.exec("printf PAYLOAD > a; printf KEEP > keep")).exitCode, 0);
            const setup = await shell.exec(sameInode ? "ln a b" : "printf OLD > b");
            assert.equal(setup.exitCode, 0, setup.stderr);
            const source = await statFusePath(view, "/a"), previous = await statFusePath(view, "/b");
            const backup = flags === "--backup=numbered" ? "b.~1~" : "b~";
            const result = await shell.exec(`mv ${flags} a b`);
            assert.deepEqual([result.exitCode, result.stdout, result.stderr],
              [0, flags === "-bv" ? "renamed 'a' -> 'b' (backup: 'b~')\n" : "", ""], flags);
            await assert.rejects(statFusePath(view, "/a"), {code: "ENOENT"});
            for (const [path, before, content] of [
              ["b", source, "PAYLOAD"], [backup, previous, sameInode ? "PAYLOAD" : "OLD"],
            ]) {
              const after = await statFusePath(view, "/" + path);
              assert.deepEqual([after.dev, after.ino, after.nlink], [before.dev, before.ino, sameInode ? 2n : 1n]);
              assert.equal(Buffer.from(await readFuseFile(view, "/" + path)).toString(), content);
            }
            assert.equal(Buffer.from(await readFuseFile(view, "/keep")).toString(), "KEEP");
            assert.deepEqual((await readFuseDirectory(view, "/")).map(e => Buffer.from(e.name).toString()).sort(),
              [...initialNames, "b", backup, "keep"].sort());
            assert.equal((await shell.exec(`rm b '${backup}' keep`)).exitCode, 0);
          }
        }
        for (const destination of ["./a", "via/a"]) {
          assert.equal((await shell.exec("printf PAYLOAD > a; printf KEEP > a~; ln -s . via")).exitCode, 0);
          const before = await statFusePath(view, "/a");
          const result = await shell.exec(`mv -b a ${destination}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr],
            [1, "", `mv: 'a' and '${destination}' are the same file\n`]);
          assert.equal((await statFusePath(view, "/a")).changeVersion, before.changeVersion);
          assert.equal(Buffer.from(await readFuseFile(view, "/a")).toString(), "PAYLOAD");
          assert.equal(Buffer.from(await readFuseFile(view, "/a~")).toString(), "KEEP");
          assert.equal((await shell.exec("rm a a~ via")).exitCode, 0);
        }
      }
    } finally {
      await shell.dispose();
      if (fs) await fs.destroy();
    }
  });
}

for (const race of ["retained-write", "source-binding", "destination", "failure", "restore-destination", "restore-backup"]) {
  test(`mv shared-inode backup keeps revision and rollback guards: ${race}`, {skip: !WebAssembly.Suspending}, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    await writeFuseFile(fs, "/a", Buffer.from("PAYLOAD"));
    await linkFusePath(fs, "/a", "/b");
    const original = await fs.lookup(fs.root, Buffer.from("a"));
    const writer = await fs.open(original.ino, {access: "readwrite"});
    const rename = fs.rename.bind(fs);
    let installs = 0;
    fs.rename = async (parent, name, destination, newName, options) => {
      if (Buffer.from(name).toString() === "a") {
        installs++;
        if (race === "retained-write") await fs.write(original.ino, writer, 0n, Buffer.from("CHANGED"));
        if (race === "source-binding") {
          await removeFusePath(fs, "/a");
          await writeFuseFile(fs, "/a", Buffer.from("REPLACED"));
        }
        if (race === "destination") await writeFuseFile(fs, "/b", Buffer.from("NEW"));
        if (["failure", "restore-destination", "restore-backup"].includes(race)) throw new FsError("EIO");
      }
      if (Buffer.from(name).toString() === "b~") {
        if (race === "restore-destination") await writeFuseFile(fs, "/b", Buffer.from("NEW"));
        if (race === "restore-backup") {
          await removeFusePath(fs, "/b~");
          await writeFuseFile(fs, "/b~", Buffer.from("NEW"));
        }
      }
      return rename(parent, name, destination, newName, options);
    };
    try {
      const result = await shell.exec("mv -b a b", {fs});
      assert.equal(installs, 1);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, race.startsWith("restore-") || race === "failure" ? /EIO/ : /EAGAIN/);
      if (race.startsWith("restore-")) assert.match(result.stderr, /EAGAIN/);
      const source = race === "retained-write" ? "CHANGED" : race === "source-binding" ? "REPLACED" : "PAYLOAD";
      assert.equal(Buffer.from(await readFuseFile(fs, "/a")).toString(), source);
      if (race === "failure") {
        assert.equal(Buffer.from(await readFuseFile(fs, "/b")).toString(), "PAYLOAD");
        assert.equal((await statFusePath(fs, "/b")).nlink, 2n);
        await assert.rejects(statFusePath(fs, "/b~"), {code: "ENOENT"});
      } else {
        if (race === "destination" || race === "restore-destination")
          assert.equal(Buffer.from(await readFuseFile(fs, "/b")).toString(), "NEW");
        else await assert.rejects(statFusePath(fs, "/b"), {code: "ENOENT"});
        assert.equal(Buffer.from(await readFuseFile(fs, "/b~")).toString(),
          race === "retained-write" ? "CHANGED" : race === "restore-backup" ? "NEW" : "PAYLOAD");
      }
    } finally {
      await fs.release(original.ino, writer);
      await fs.forget(original.ino, 1);
      await shell.dispose();
      await fs.destroy();
    }
  });
}

for (const forceNative of [false, true]) {
  test(`mv accepts existing backup hard links without losing source bindings (forceNative=${forceNative})`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative});
    try {
      for (const relation of ["all", "destination", "source"]) {
        const setup = await shell.exec("printf PAYLOAD > a; " + (relation === "all"
          ? "ln a b; ln a b~" : "printf OLD > b; ln " + (relation === "source" ? "a" : "b") + " b~"));
        assert.equal(setup.exitCode, 0, setup.stderr);
        const source = await statFusePath(shell.fs, "/a"), previous = await statFusePath(shell.fs, "/b");
        const result = await shell.exec("mv -bv a b");
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [0, "renamed 'a' -> 'b' (backup: 'b~')\n", ""], relation);
        assert.equal((await statFusePath(shell.fs, "/b")).ino, source.ino);
        assert.equal((await statFusePath(shell.fs, "/b~")).ino, previous.ino);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/b")).toString(), "PAYLOAD");
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/b~")).toString(), relation === "all" ? "PAYLOAD" : "OLD");
        if (relation === "all") {
          assert.equal((await statFusePath(shell.fs, "/a")).ino, source.ino);
          assert.equal((await statFusePath(shell.fs, "/a")).changeVersion, source.changeVersion);
          assert.equal((await statFusePath(shell.fs, "/b")).nlink, 3n);
        } else {
          await assert.rejects(statFusePath(shell.fs, "/a"), {code: "ENOENT"});
          assert.equal((await statFusePath(shell.fs, "/b")).nlink, 1n);
          assert.equal((await statFusePath(shell.fs, "/b~")).nlink, 1n);
        }
        assert.equal((await shell.exec("touch b.~1~")).exitCode, 0);
        const conflict = await shell.exec("mv -b b~ b");
        assert.deepEqual([conflict.exitCode, conflict.stdout, conflict.stderr], [1, "",
          "mv: backing up 'b' might destroy source;  'b~' not moved\n"]);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/b")).toString(), "PAYLOAD");
        await assert.rejects(statFusePath(shell.fs, "/b.~2~"), {code: "ENOENT"});
        assert.equal((await shell.exec("rm -f a b b~ b.~1~")).exitCode, 0);
      }
    } finally { await shell.dispose(); }
  });
}

for (const timing of ["before-backup", "after-backup"]) {
  test(`mv rejects a retained source write ${timing} when replacing its backup alias`, {skip: !WebAssembly.Suspending}, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    await writeFuseFile(fs, "/a", Buffer.from("PAYLOAD"));
    await linkFusePath(fs, "/a", "/b~");
    await writeFuseFile(fs, "/b", Buffer.from("OLD"));
    const original = await fs.lookup(fs.root, Buffer.from("a"));
    const writer = await fs.open(original.ino, {access: "readwrite"});
    const rename = fs.rename.bind(fs);
    let raced = false;
    fs.rename = async (parent, name, destination, newName, options) => {
      if (Buffer.from(name).toString() === (timing === "before-backup" ? "b" : "a")) {
        raced = true;
        await fs.write(original.ino, writer, 0n, Buffer.from("CHANGED"));
      }
      return rename(parent, name, destination, newName, options);
    };
    try {
      const result = await shell.exec("mv -b a b", {fs});
      assert.equal(raced, true);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /EAGAIN/);
      assert.equal(Buffer.from(await readFuseFile(fs, "/a")).toString(), "CHANGED");
      assert.equal(Buffer.from(await readFuseFile(fs, "/b")).toString(), "OLD");
      if (timing === "before-backup")
        assert.equal(Buffer.from(await readFuseFile(fs, "/b~")).toString(), "CHANGED");
      else await assert.rejects(statFusePath(fs, "/b~"), {code: "ENOENT"});
    } finally {
      await fs.release(original.ino, writer);
      await fs.forget(original.ino, 1);
      await shell.dispose();
      await fs.destroy();
    }
  });
}
