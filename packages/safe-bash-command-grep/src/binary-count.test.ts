import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { createGrepAliases } from "./aliases.js";

// Recorded GNU grep 3.11 results; binary counts split on NUL as well as LF.
const grep = createGrepCommand();
for (const [input, flags, pattern, stdout, exitCode] of [
  ["a\0hit\0b\0hit\0", [], "hit", "2\n", 0],
  ["hit\0hit\n", [], "hit", "2\n", 0],
  ["hit\nhit\n", [], "hit", "2\n", 0],
  ["a\0hit\0b\0hit\0", ["-a"], "hit", "1\n", 0],
  ["hit\0hit\n", ["--binary-files=text"], "hit", "1\n", 0],
  ["hit\0hit\n", [], "absent", "0\n", 1],
  ["hit\0hit\n", ["-I"], "hit", "0\n", 1],
  ["hit\0hit\n", ["-m1"], "hit", "1\n", 0],
  ["hit\0hit\n", ["-z"], "hit", "2\0", 0],
] as const) {
  for (const mode of [[], ["-F"], ["-E"]]) {
    test(`grep binary count ${JSON.stringify([input, flags, mode, pattern])}`, async () => {
      let out = "", err = "";
      const result = await grep.execute({
        command: "grep", args: [...mode, "-c", ...flags, pattern], cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
        signal: new AbortController().signal,
        stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, { exitCode, stdout, stderr: "" });
    });
  }
}

for (const command of createGrepAliases(grep)) {
  test(`${command.name} counts binary file segments`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a", Buffer.from("a\0hit\0b\0hit\0"));
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: command.name, args: ["-c", "hit", "a"], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: "2\n", stderr: "" });
  });
}

test("binary count preserves split records and closes input at max-count", async () => {
  let stdout = "", closed = false;
  const result = await grep.execute({
    command: "grep", args: ["-cm2", "hit"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: (async function* () {
      try {
        yield Buffer.from("hi");
        yield Buffer.from("t\0hi");
        yield Buffer.from("t\n");
        assert.fail("read past max-count");
      } finally { closed = true; }
    })(), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, closed }, { exitCode: 0, stdout: "2\n", closed: true });
});
