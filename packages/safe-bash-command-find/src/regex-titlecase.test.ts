import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";
import reference from "./regex-titlecase.json" with { type: "json" };

// Recorded GNU Find selections; no host commands or locale-dependent predicates.
for (const type of reference.types) {
  for (const { locale, pattern, matches } of reference.cases) {
    for (const LC_ALL of locale === "C" ? ["C", "POSIX"] : [locale]) {
      test(`find ${type} ${LC_ALL} titlecase ${pattern}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await mkdirFusePath(fs, "/work");
        for (const [index, name] of reference.names.entries()) {
          await writeFuseFile(fs, `/work/${name}`, Uint8Array.of(index, 0, 255));
        }
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        let held = 0;
        const result = await createFindCommand().execute({
          command: "find", args: [".", "-regextype", type, "-type", "f", "-regex", pattern, "-printf", "%f\\0"],
          cwd: "/work", env: { LC_ALL }, fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(Buffer.concat(stderr).length, 0);
        assert.equal(held, 0, "matching releases all reservations");
        const expected = matches.map(index => reference.names[index]!);
        assert.deepEqual(Buffer.concat(stdout).toString().split("\0").sort(), [...expected, ""].sort());
        for (const [index, name] of reference.names.entries()) {
          assert.deepEqual(await readFuseFile(fs, `/work/${name}`), Uint8Array.of(index, 0, 255));
        }
      });
    }
  }
}
