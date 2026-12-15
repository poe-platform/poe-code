import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBaseCommand } from "./base.js";

// Recorded GNU coreutils 9.4 diagnostics, LC_ALL=C. Invalid arguments must not read stdin.
for (const [args, diagnostic, hint] of [
  [["-x"], "invalid option -- 'x'", true],
  [["--unknown"], "unrecognized option '--unknown'", true],
  [["-w"], "option requires an argument -- 'w'", true],
  [["--wrap"], "option '--wrap' requires an argument", true],
  [["one", "two"], "extra operand 'two'", true],
  [["-wno"], "invalid wrap size: 'no'", false],
  [["--wrap=-1"], "invalid wrap size: '-1'", false],
  [["--wrap="], "invalid wrap size: ''", false],
  [["missing"], "missing: No such file or directory", false],
  [["./missing"], "./missing: No such file or directory", false],
  [["missing file"], "'missing file': No such file or directory", false],
] as const) test(`base32 diagnostic: ${args.join(" ")}`, async () => {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  const result = await createBaseCommand("base32", Infinity).execute({
    command: "base32", ...createCommandArguments(args), cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: { [Symbol.asyncIterator]() { assert.fail("invalid arguments consumed stdin"); } },
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 1, stdout: "",
    stderr: `base32: ${diagnostic}\n${hint ? "Try 'base32 --help' for more information.\n" : ""}`,
  });
  await fs.destroy();
});

for (const [args, input, stdout, stderr, exitCode, limit] of [
  [["-w0"], "foo", "MZXW6===", "", 0, Infinity],
  [["-d"], "MZXW6===", "foo", "", 0, Infinity],
  [["-d"], "MZXW6===!", "foo", "base32: invalid input\n", 1, Infinity],
  [[], "foo", "", "base32: EFBIG: byte command input limit exceeded\n", 1, 2],
] as const) test(`base32 preserves conversion and limits: ${JSON.stringify({ args, input, limit })}`, async () => {
  let actualOut = "", actualError = "";
  const fs = createMemoryFuseFileSystem();
  const result = await createBaseCommand("base32", limit).execute({
    command: "base32", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { actualOut += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { actualError += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout: actualOut, stderr: actualError }, { exitCode, stdout, stderr });
  await fs.destroy();
});
