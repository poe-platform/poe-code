import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createFgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 -F, LC_ALL=C. Counts end in LF even with NUL records.
for (const route of ["stdin", "file"]) {
  test(`fgrep count output through ${route}`, async (t) => {
    const command = createFgrepCommand();
    const fs = createMemoryFuseFileSystem();
    for (const [name, args, input, patterns, stdout, exitCode] of [
      ["NUL records", ["-zc", "-e", "a.b[0]"], "a.b[0]\0none\0", "", "1\n", 0],
      ["NUL nonmatch", ["-zc", "-e", "a.b[0]"], "none\0", "", "0\n", 1],
      ["empty pattern file", ["-c", "-f", "/patterns"], "hit\nmiss\n", "", "", 1],
      ["blank pattern", ["-c", "-f", "/patterns"], "hit\nmiss\n", "\n", "2\n", 0],
      ["empty patterns after blank", ["-c", "-f", "/patterns"], "hit\nmiss\n", "", "", 1],
    ] as const) await t.test(name, async () => {
      await writeFuseFile(fs, "/patterns", Buffer.from(patterns));
      await writeFuseFile(fs, "/report", Buffer.from(input));
      const values = createCommandArguments([...args, ...(route === "file" ? ["/report"] : [])]);
      const out: Uint8Array[] = [], err: Uint8Array[] = [];
      const result = await command.execute({
        command: "fgrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
        fs, stdin: toByteSource(route === "stdin" ? input : ""),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { out.push(bytes.slice()); } },
        stderr: { async write(bytes) { err.push(bytes.slice()); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(out), stderr: Buffer.concat(err) },
        { exitCode, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) }, name);
    });
  });
}
