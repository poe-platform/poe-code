import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// Recorded GNU findutils 4.9/4.10 behavior, replayed entirely in memory.
const names = ["ax", "Ax", "1x", "éx", "Éx", "Ωx", "中x"];
const locales: [Record<string, string>, boolean][] = [
  [{ LC_ALL: "C" }, false],
  [{ LC_ALL: "POSIX" }, false],
  [{ LC_ALL: "C.UTF-8" }, true],
  [{ LANG: "C" }, false],
  [{ LANG: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8", LC_CTYPE: "C" }, false],
  [{ LANG: "C", LC_CTYPE: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8", LC_CTYPE: "C.UTF-8", LC_ALL: "C" }, false],
  [{ LANG: "C", LC_CTYPE: "C", LC_ALL: "C.UTF-8" }, true],
  [{ LANG: "POSIX", LC_CTYPE: "", LC_ALL: "" }, false],
  [{ LANG: "C.UTF-8", LC_CTYPE: "", LC_ALL: "" }, true],
];
const records = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1").split("\0").sort();

for (const type of ["findutils-default", "emacs", "posix-basic", "posix-extended", "posix-minimal-basic"]) {
  for (const predicate of ["-regex", "-iregex"]) {
    for (const [env, unicode] of locales) {
      test(`find ${type} ${predicate} character locale ${JSON.stringify(env)}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        for (const [index, name] of names.entries()) await writeFuseFile(fs, `/work/${name}`, Uint8Array.of(index, 0, 255));
        const insensitive = predicate === "-iregex";
        const cases: [string, string[]][] = [
          [".x", unicode ? names : ["ax", "Ax", "1x"]],
          ["..x", unicode ? [] : ["éx", "Éx", "Ωx"]],
          ["...x", unicode ? [] : ["中x"]],
          ["[^a-z]x", [...(insensitive ? [] : ["Ax"]), "1x", ...(unicode ? ["éx", "Éx", "Ωx", "中x"] : [])]],
          ["[^a-z][^a-z]x", unicode ? [] : ["éx", "Éx", "Ωx"]],
          ["éx", insensitive && unicode ? ["éx", "Éx"] : ["éx"]],
          ["Ax", insensitive ? ["ax", "Ax"] : ["Ax"]],
          ["[é]x", unicode ? insensitive ? ["éx", "Éx"] : ["éx"] : []],
        ];
        if (type.startsWith("posix-")) cases.push(
          ["[[:alpha:]]x", unicode ? names.filter(name => name !== "1x") : ["ax", "Ax"]],
          ["[[:digit:]]x", ["1x"]],
        );
        for (const [pattern, selected] of cases) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          let held = 0;
          const result = await createFindCommand().execute({
            command: "find", args: [".", "-regextype", type, "-type", "f", predicate, `./${pattern}`, "-print0"],
            cwd: "/work", env, fs, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
          });
          assert.equal(result.exitCode, 0, pattern);
          assert.equal(Buffer.concat(stderr).length, 0, pattern);
          assert.deepEqual(records(Buffer.concat(stdout)), records(Buffer.from(selected.map(name => `./${name}\0`).join(""))), pattern);
          assert.equal(held, 0, "matching releases all reservations");
        }
        for (const [index, name] of names.entries()) assert.deepEqual(await readFuseFile(fs, `/work/${name}`), Uint8Array.of(index, 0, 255));
      });
    }
  }
}
