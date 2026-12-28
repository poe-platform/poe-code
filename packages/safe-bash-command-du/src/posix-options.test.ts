import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu } from "./index.js";
import { run } from "./test-helpers.js";

const files: Readonly<Record<string, string>> = {
  a: "123", "-h": "12345", "--help": "1234567", "--": "9", "--total": "12", "-b": "123456",
};

// Recorded GNU coreutils 9.4/9.10 results for these regular files.
const cases = [
  [["-b", "a", "-h"], "3\ta\n5\t-h\n", "3\ta\n"],
  [["-b", "a", "--help"], "3\ta\n7\t--help\n", undefined],
  [["-b", "a", "--", "-h"], "3\ta\n1\t--\n5\t-h\n", "3\ta\n5\t-h\n"],
  [["-b", "a", "--total"], "3\ta\n2\t--total\n", "3\ta\n3\ttotal\n"],
  [["-b", "a", "-b"], "3\ta\n6\t-b\n", "3\ta\n"],
  [["-b", "--", "a", "-h"], "3\ta\n5\t-h\n", "3\ta\n5\t-h\n"],
  [["-b", "-h", "a"], "3\ta\n", "3\ta\n"],
] as const;

for (const value of ["1", "", undefined]) {
  const env = value === undefined ? {} : { POSIXLY_CORRECT: value };
  for (const [args, posixOutput, gnuOutput] of cases) {
    const stdout = value === undefined ? gnuOutput : posixOutput;
    test(`du option boundary: POSIXLY_CORRECT=${JSON.stringify(value)} ${args.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const [name, content] of Object.entries(files)) {
          await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
        }
        const result = await run(args, {}, { fs, env });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        if (stdout === undefined) assert.match(result.stdout, /^Usage: du /u);
        else assert.equal(result.stdout, stdout);
        for (const [name, content] of Object.entries(files)) {
          assert.deepEqual(await readFuseFile(fs, `/${name}`), new TextEncoder().encode(content));
        }
      } finally { await fs.destroy(); }
    });

    test(`sync du option boundary: POSIXLY_CORRECT=${JSON.stringify(value)} ${args.join(" ")}`, () => {
      assert.equal(evalSyncDu(args, "/", env, path => {
        const content = files[path.slice(1)];
        return content === undefined ? undefined : { type: "file", size: content.length };
      }), stdout);
    });
  }
}
