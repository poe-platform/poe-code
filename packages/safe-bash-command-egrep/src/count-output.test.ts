import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 -E, LC_ALL=C. NUL records still produce LF-terminated counts.
for (const route of ["stdin", "file"]) {
  test(`egrep count output through ${route}`, async (t) => {
    const command = createEgrepCommand();
    const fs = createMemoryFuseFileSystem();
    const filename = route === "file" ? "report" : "(standard input)";
    for (const [name, args, input, patterns, stdout, exitCode] of [
      ["NUL records", ["-zc", "-e", "error|warn(ing)?"], "error\0none\0warning\0", "", "2\n", 0],
      ["NUL nonmatch", ["-zc", "-e", "error|warn(ing)?"], "none\0", "", "0\n", 1],
      ["NUL filename and records", ["-zHcZ", "-e", "error|warn(ing)?"], "error\0", "", `${filename}\0` + "1\n", 0],
      ["empty pattern file", ["-c", "-f", "patterns"], "error\nnone\nwarning\n", "", "", 1],
      ["empty patterns with filename", ["-HcZ", "-f", "patterns"], "error\nnone\nwarning\n", "", "", 1],
      ["blank pattern", ["-c", "-f", "patterns"], "error\nnone\nwarning\n", "\n", "3\n", 0],
      ["empty patterns after blank", ["-c", "-f", "patterns"], "error\nnone\nwarning\n", "", "", 1],
    ] as const) await t.test(name, async () => {
      await writeFuseFile(fs, "/patterns", Buffer.from(patterns));
      await writeFuseFile(fs, "/report", Buffer.from(input));
      const values = createCommandArguments([...args, route === "file" ? "report" : "-"]);
      const out: Uint8Array[] = [], err: Uint8Array[] = [];
      const result = await command.execute({
        command: "egrep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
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
