import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBase32Command } from "./index.js";

test("base32 help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createBase32Command().execute({
  command: "base32", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

// GNU coreutils 9.4 rejects incomplete groups without emitting their bytes.
for (const [input, expected, exitCode] of [
 ["MY", "", 1],
 ["MZXW6", "", 1],
 ["MZXW6YTBMY", "fooba", 1],
 ["MZXW6===", "foo", 0],
] as const) test(`base32 -d validates the final group in ${input}`, async () => {
 let stdout = "", stderr = "";
 const result = await createBase32Command().execute({
  command: "base32", args: ["-d"], cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(stdout, expected);
 assert.equal(result.exitCode, exitCode);
 assert.equal(stderr, exitCode === 0 ? "" : "base32: invalid input\n");
});

test("base32 factory rejects an option after a POSIX file operand before reading input", async () => {
 let stdout = "", stderr = "";
 const result = await createBase32Command().execute({
  command: "base32", ...createCommandArguments(["input", "-d"]), cwd: "/", env: { POSIXLY_CORRECT: "" },
  fs: createMemoryFuseFileSystem(),
  stdin: { [Symbol.asyncIterator]() { assert.fail("invalid operands must not consume input"); } },
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.deepEqual([result.exitCode, stdout, stderr],
  [1, "", "base32: extra operand '-d'\nTry 'base32 --help' for more information.\n"]);
});
