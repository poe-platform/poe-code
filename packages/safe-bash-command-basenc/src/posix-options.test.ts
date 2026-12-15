import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createBasencCommand } from "./index.js";

// GNU getopt_long treats options after FILE as operands when POSIXLY_CORRECT
// is present, including an empty value. Without it, options may follow FILE.
for (const posix of [undefined, "", "1"]) {
  for (const option of ["-d", "--help", "--version"]) {
    test(`basenc --base16 FILE ${option}, POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = new TextEncoder().encode("66");
      await writeFuseFile(fs, "/input", input);
      let stdout = "", stderr = "";
      try {
        const result = await createBasencCommand().execute({
          command: "basenc", ...createCommandArguments(["--base16", "/input", option]),
          cwd: "/", env: posix === undefined ? {} : { POSIXLY_CORRECT: posix }, fs,
          signal: new AbortController().signal,
          stdin: { [Symbol.asyncIterator]() { assert.fail("must not read stdin"); } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (posix !== undefined) {
          assert.deepEqual([result.exitCode, stdout, stderr], [
            1, "", `basenc: extra operand '${option}'\nTry 'basenc --help' for more information.\n`,
          ]);
        } else {
          assert.deepEqual([result.exitCode, stderr], [0, ""]);
          if (option === "-d") assert.equal(stdout, "f");
          else assert.ok(stdout.startsWith(option === "--help" ? "Usage: basenc " : "basenc ("));
        }
        assert.deepEqual(await readFuseFile(fs, "/input"), input);
      } finally { await fs.destroy(); }
    });
  }
}

test("basenc decodes when the option precedes the POSIX operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("66"));
  let stdout = "", stderr = "";
  try {
    const result = await createBasencCommand().execute({
      command: "basenc", ...createCommandArguments(["--base16", "-d", "/input"]),
      cwd: "/", env: { POSIXLY_CORRECT: "1" }, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("must not read stdin"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, "f", ""]);
  } finally { await fs.destroy(); }
});
