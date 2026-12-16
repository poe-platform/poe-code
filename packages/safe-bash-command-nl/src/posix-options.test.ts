import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNlCommand } from "./index.js";

async function run(args: string[], env: Record<string, string>, files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
    const result = await createNlCommand().execute({
      command: "nl", ...createCommandArguments(["-w1", "-s|", ...args]), cwd: "/", env, fs,
      stdin: toByteSource("A\n\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    for (const [path, text] of Object.entries(files)) {
      assert.deepEqual(await readFuseFile(fs, path), new TextEncoder().encode(text));
    }
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// GNU nl/getopt_long: a present POSIXLY_CORRECT (even empty) ends option
// parsing at the first operand. Otherwise options may follow filenames.
for (const posix of ["", "1"]) {
  for (const operand of ["/input", "-"]) {
    test(`nl treats -ba after ${operand} as a file with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
      assert.deepEqual(await run([operand, "-ba"], { POSIXLY_CORRECT: posix }, {
        "/input": "A\n\n", "/-ba": "B\n\n",
      }), { exitCode: 0, stdout: "1|A\n  \n2|B\n  \n", stderr: "" });
    });
  }
  test(`nl reports a missing option-like filename with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
    const result = await run(["/input", "-ba"], { POSIXLY_CORRECT: posix }, { "/input": "A\n\n" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "1|A\n  \n");
    assert.ok(result.stderr.includes("-ba"), result.stderr);
  });
  test(`nl accepts options before the first POSIX operand (${JSON.stringify(posix)})`, async () => {
    assert.deepEqual(await run(["-ba", "/input"], { POSIXLY_CORRECT: posix }, { "/input": "A\n\n" }), {
      exitCode: 0, stdout: "1|A\n2|\n", stderr: "",
    });
  });
}

test("nl permutes options after a filename when POSIXLY_CORRECT is absent", async () => {
  assert.deepEqual(await run(["/input", "-ba"], {}, { "/input": "A\n\n", "/-ba": "B\n" }), {
    exitCode: 0, stdout: "1|A\n2|\n", stderr: "",
  });
});
