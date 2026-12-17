import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZgrepCommand } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const bytes = gzipSync("hit\nmiss\n");
  for (const name of ["data.gz", "-n", "--help", "-r", "-2", "--color", "-f"]) {
    await writeFuseFile(fs, "/" + name, bytes);
  }
  const carrier = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createZgrepCommand().execute({
    command: "zgrep", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env,
    stdin: toByteSource("hit\nmiss\n"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/data.gz"), new Uint8Array(bytes));
  return { exitCode: result.exitCode, stdout, stderr };
}

// GNU zgrep (gzip 1.12) forwards device actions to grep and stops at the
// first operand whenever POSIXLY_CORRECT is present, including an empty value.
for (const option of [["-D", "read"], ["-Dskip"], ["--devices=read"], ["--devices=skip"]]) {
  test(`zgrep forwards ${option.join(" ")}`, async () => {
    assert.deepEqual(await run([...option, "hit", "data.gz"]), {
      exitCode: 0, stdout: "hit\n", stderr: "",
    });
  });
}

test("zgrep delegates invalid device actions to grep", async () => {
  assert.deepEqual(await run(["-D", "invalid", "hit", "data.gz"]), {
    exitCode: 2, stdout: "", stderr: "zgrep: invalid argument 'invalid' for 'devices'\n",
  });
});

for (const value of ["", "1"]) {
  for (const file of ["-n", "--help", "-r", "-2", "--color", "-f"]) {
    test(`zgrep treats ${file} as a filename with POSIXLY_CORRECT=${value}`, async () => {
      assert.deepEqual(await run(["hit", file], { POSIXLY_CORRECT: value }), {
        exitCode: 0, stdout: "hit\n", stderr: "",
      });
    });
  }
}

test("zgrep still permutes options without POSIXLY_CORRECT", async () => {
  assert.deepEqual(await run(["hit", "-n", "data.gz"]), {
    exitCode: 0, stdout: "1:hit\n", stderr: "",
  });
});

test("zgrep honors option arguments before the POSIX operand boundary", async () => {
  assert.deepEqual(await run(["-D", "read", "-n", "-e", "hit", "data.gz", "--help"], { POSIXLY_CORRECT: "1" }), {
    exitCode: 0, stdout: "data.gz:1:hit\n--help:1:hit\n", stderr: "",
  });
});

test("zgrep treats stdin as an operand boundary", async () => {
  assert.deepEqual(await run(["-e", "hit", "-", "--help"], { POSIXLY_CORRECT: "1" }), {
    exitCode: 0, stdout: "(standard input):hit\n--help:hit\n", stderr: "",
  });
});

test("zgrep still rejects directory traversal", async () => {
  assert.deepEqual(await run(["-r", "hit", "data.gz"]), {
    exitCode: 2, stdout: "", stderr: "zgrep: option -r is not supported by zgrep\n",
  });
});
