import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// Recorded GNU Find 4.9/4.10 class selections, replayed without host processes.
const letters = ["A", "a", "中", "א", "ب", "अ", "あ", "한", "ß", "İ", "ı", "I", "i"];
const names = [...letters, "1", "_", "!"].map(letter => `${letter}x`);
const records = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1").split("\0").sort();

for (const type of ["posix-basic", "posix-extended", "posix-minimal-basic", "gnu-awk", "grep", "sed"]) {
  for (const LC_ALL of ["C.UTF-8", "C", "POSIX"]) {
    for (const predicate of ["-regex", "-iregex"]) {
      test(`find ${type} ${LC_ALL} ${predicate} upper/lower classes`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        for (const [index, name] of names.entries()) await writeFuseFile(fs, `/work/${name}`, Uint8Array.of(index, 0, 255));
        const unicode = LC_ALL === "C.UTF-8", insensitive = predicate === "-iregex";
        const alpha = unicode ? letters : ["A", "a", "I", "i"];
        const classes: [string, string[]][] = [
          ["alpha", alpha],
          ["alnum", [...alpha, "1"]],
          ["upper", insensitive ? alpha : unicode ? ["A", "İ", "I"] : ["A", "I"]],
          ["lower", insensitive ? alpha : unicode ? ["a", "ß", "ı", "i"] : ["a", "i"]],
        ];
        for (const [name, selected] of classes) {
          for (const negate of [false, true]) {
            const pattern = `./[${negate ? "^" : ""}[:${name}:]]x`;
            // C/POSIX brackets consume one byte, including when negated.
            const expected = names.filter(file => (unicode || Buffer.byteLength(file) === 2)
              && selected.includes(file.slice(0, -1)) !== negate);
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            let held = 0;
            const result = await createFindCommand().execute({
              command: "find", args: [".", "-regextype", type, "-type", "f", predicate, pattern, "-print0"],
              cwd: "/work", env: { LC_ALL }, fs, stdin: toByteSource(""), signal: new AbortController().signal,
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
              stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
              memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
            });
            assert.equal(result.exitCode, 0, pattern);
            assert.equal(Buffer.concat(stderr).length, 0, pattern);
            assert.equal(held, 0, "matching releases all reservations");
            assert.deepEqual(records(Buffer.concat(stdout)), records(Buffer.from(expected.map(file => `./${file}\0`).join(""))), pattern);
          }
        }
        for (const [index, name] of names.entries()) assert.deepEqual(await readFuseFile(fs, `/work/${name}`), Uint8Array.of(index, 0, 255));
      });
    }
  }
}
