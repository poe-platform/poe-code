import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, resolveFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// Recorded GNU findutils 4.9/4.10 results; no host locale or filesystem is used.
const names = ["A", "a", "1", "é", "É", "界"];
const locales: [Record<string, string>, boolean][] = [
  [{ LC_ALL: "C" }, false],
  [{ LC_ALL: "POSIX" }, false],
  [{ LC_ALL: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8", LC_CTYPE: "C" }, false],
  [{ LANG: "C", LC_CTYPE: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8", LC_CTYPE: "C.UTF-8", LC_ALL: "C" }, false],
  [{ LANG: "C", LC_CTYPE: "C", LC_ALL: "C.UTF-8" }, true],
  [{ LANG: "C.UTF-8", LC_CTYPE: "", LC_ALL: "" }, true],
];
const records = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1").split("\0").sort();

for (const predicate of ["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-lname", "-ilname"]) {
  for (const [env, unicode] of locales) {
    test(`find ${predicate} uses character locale ${JSON.stringify(env)}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/tree");
      for (const [index, name] of names.entries()) {
        await writeFuseFile(fs, `/tree/${name}`, Uint8Array.of(index, 0, 255));
        await symlinkFusePath(fs, name, `/tree/link${index}`);
      }
      const link = predicate.endsWith("lname");
      const path = predicate.endsWith("path") || predicate.endsWith("wholename");
      const insensitive = predicate.startsWith("-i");
      const cases: [string, string[]][] = [
        ["[[:alpha:]]", unicode ? ["A", "a", "é", "É", "界"] : ["A", "a"]],
        ["?", unicode ? names : ["A", "a", "1"]],
        ["é", insensitive && unicode ? ["é", "É"] : ["é"]],
        ["A", insensitive ? ["A", "a"] : ["A"]],
      ];
      if (!insensitive) cases.push(["[[:upper:]]", unicode ? ["A", "É"] : ["A"]]);
      for (const [pattern, selected] of cases) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        let held = 0;
        const result = await createFindCommand().execute({
          command: "find", args: ["tree", "-type", link ? "l" : "f", predicate, path ? `tree/${pattern}` : pattern, "-print0"],
          cwd: "/", env, fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
        });
        assert.equal(result.exitCode, 0, pattern);
        assert.equal(Buffer.concat(stderr).length, 0, pattern);
        assert.deepEqual(records(Buffer.concat(stdout)), records(Buffer.from(selected.map(name =>
          `tree/${link ? `link${names.indexOf(name)}` : name}\0`).join(""))), pattern);
        assert.equal(held, 0, "matching releases all reservations");
      }
      for (const [index, name] of names.entries()) {
        assert.deepEqual(await readFuseFile(fs, `/tree/${name}`), Uint8Array.of(index, 0, 255));
        const target = await resolveFusePath(fs, `/tree/link${index}`, { followFinal: false });
        try { assert.deepEqual(Buffer.from(await fs.readlink(target.ino)), Buffer.from(name)); }
        finally { await target.forget(); }
      }
    });
  }
}
