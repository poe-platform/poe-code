import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, readFuseDirectory, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./test-helpers.js";

// Expected outcomes recorded with GNU coreutils 9.4 and 9.12.
for (const backup of ["none", "simple", "numbered"] as const) {
  for (const initial of [undefined, "one", "old"]) {
    for (const second of ["one/item", "./one/item", "equal/item", "dest/item", "two/item"]) {
      test(`compare shared destination: ${backup} backup, initial ${initial}, second ${second}`, async () => {
        const fs = createMemoryFuseFileSystem();
        for (const directory of ["one", "equal", "two", "dest"]) await mkdirFusePath(fs, `/${directory}`);
        for (const [path, content] of [["one/item", "one"], ["equal/item", "one"], ["two/item", "two"], ...initial === undefined ? [] : [["dest/item", initial]]]) {
          await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content), { mode: 0o755 });
          await setattrFusePath(fs, `/${path}`, { mtimeNs: 2000000000n });
        }
        const before = initial === undefined ? undefined : await statFusePath(fs, "/dest/item");
        const firstCopies = initial !== "one", secondDiffers = second === "two/item";
        const rejected = firstCopies && secondDiffers && backup !== "numbered";
        const secondCopies = secondDiffers && !rejected;
        const expectedFiles: Record<string, string> = { item: secondCopies ? "two" : "one" };
        let stdout = "", backupNumber = 0;
        const copy = (source: string, previous: string | undefined) => {
          let suffix = "";
          if (previous !== undefined) {
            if (backup === "none") stdout += "removed 'dest/item'\n";
            else {
              const name = backup === "simple" ? "item~" : `item.~${++backupNumber}~`;
              expectedFiles[name] = previous;
              suffix = ` (backup: 'dest/${name}')`;
            }
          }
          stdout += `'${source}' -> 'dest/item'${suffix}\n`;
        };
        if (firstCopies) copy("one/item", initial);
        if (secondCopies) copy(second, "one");

        assert.deepEqual(await run(["-Cv", ...backup === "none" ? [] : [`--backup=${backup}`], "one/item", second, "dest"], fs), {
          exitCode: rejected ? 1 : 0,
          stdout,
          stderr: rejected ? `install: will not overwrite just-created 'dest/item' with '${second}'\n` : "",
        });
        assert.deepEqual((await readFuseDirectory(fs, "/dest")).map(entry => new TextDecoder().decode(entry.name)).sort(), Object.keys(expectedFiles).sort());
        for (const [name, content] of Object.entries(expectedFiles)) {
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/dest/${name}`)), content);
          const stat = await statFusePath(fs, `/dest/${name}`);
          assert.equal(stat.type, "file");
          assert.equal(stat.mode! & 0o7777, 0o755);
          assert.equal(stat.uid, 0);
          assert.equal(stat.gid, 0);
        }
        const after = await statFusePath(fs, "/dest/item");
        if (!firstCopies && !secondCopies) {
          assert.equal(after.ino, before!.ino);
          assert.equal(after.mtimeNs, before!.mtimeNs);
        } else {
          if (before) assert.notEqual(after.ino, before.ino);
          assert.notEqual(after.mtimeNs, 2000000000n);
        }
        for (const name of Object.keys(expectedFiles).filter(name => name !== "item")) {
          if (name === "item~" || name === "item.~1~" && initial !== undefined) {
            const saved = await statFusePath(fs, `/dest/${name}`);
            assert.equal(saved.ino, before!.ino);
            assert.equal(saved.mtimeNs, before!.mtimeNs);
          }
        }
      });
    }
  }
}

test("a comparison skip keeps protection for a destination created by an earlier operand", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["one", "two", "dest"]) await mkdirFusePath(fs, `/${directory}`);
  await writeFuseFile(fs, "/one/item", Uint8Array.of(1), { mode: 0o755 });
  await writeFuseFile(fs, "/two/item", Uint8Array.of(2), { mode: 0o755 });
  assert.deepEqual(await run(["-Cv", "one/item", "one/item", "two/item", "dest"], fs), {
    exitCode: 1,
    stdout: "'one/item' -> 'dest/item'\n",
    stderr: "install: will not overwrite just-created 'dest/item' with 'two/item'\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/dest/item"), Uint8Array.of(1));
});

test("repeated-source comparison still requires known caller identity", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dest");
  await writeFuseFile(fs, "/item", Uint8Array.of(1), { mode: 0o755 });
  assert.deepEqual(await run(["-Cv", "item", "item", "dest"], fs, {}, {}, false), {
    exitCode: 1,
    stdout: "'item' -> 'dest/item'\n",
    stderr: "install: will not overwrite just-created 'dest/item' with 'item'\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/dest/item"), Uint8Array.of(1));
});
