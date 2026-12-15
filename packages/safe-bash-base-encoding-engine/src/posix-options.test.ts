import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

// GNU getopt_long stops at the first operand whenever POSIXLY_CORRECT is set,
// including an empty value. A trailing option is then an extra operand.
for (const command of ["base32", "base64", "basenc"] as const) {
  for (const posix of [undefined, "", "1"]) {
    for (const operand of ["-", "/input"]) for (const option of ["-d", "--decode", "--help", "--version"]) {
      test(`${command} ${operand} then ${option}, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
        let stdout = "", stderr = "", reads = 0;
        const prefix = command === "basenc" ? ["--base32"] : [];
        const input = command === "base64" ? "Zg==" : "MY======";
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
        const result = await createBaseCommand(command, 32).execute({
          command, ...createCommandArguments([...prefix, operand, option]), cwd: "/",
          env: posix === undefined ? {} : { POSIXLY_CORRECT: posix },
          fs, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode(input); } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (posix !== undefined) {
          assert.deepEqual([result.exitCode, stdout, stderr, reads],
            [1, "", `${command}: extra operand '${option}'\nTry '${command} --help' for more information.\n`, 0]);
        } else {
          assert.deepEqual([result.exitCode, stderr], [0, ""]);
          if (option === "-d" || option === "--decode") assert.equal(stdout, "f");
          else assert.ok(stdout.startsWith(option === "--help" ? `Usage: ${command} ` : `${command} (`));
        }
      });
    }
    test(`${command} decode before operand, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      let stdout = "", stderr = "";
      const result = await createBaseCommand(command, 32).execute({
        command, ...createCommandArguments([...(command === "basenc" ? ["--base32"] : []), "-d", "-"]),
        cwd: "/", env: posix === undefined ? {} : { POSIXLY_CORRECT: posix },
        fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: toByteSource(command === "base64" ? "Zg==" : "MY======"),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, "f", ""]);
    });
  }
}
