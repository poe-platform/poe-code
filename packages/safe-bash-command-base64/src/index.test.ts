import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBase64Command } from "./index.js";

test("base64 help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createBase64Command().execute({
  command: "base64", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

// Recorded GNU coreutils usage contract: errors exit 1 without consuming stdin.
for (const [args, diagnostic, hint] of [
 [["-x"], "invalid option -- 'x'", true],
 [["--unknown"], "unrecognized option '--unknown'", true],
 [["-w"], "option requires an argument -- 'w'", true],
 [["--wrap"], "option '--wrap' requires an argument", true],
 [["-wno", "--help"], "invalid wrap size: 'no'", false],
 [["-wno"], "invalid wrap size: 'no'", false],
 [["--wrap=-1"], "invalid wrap size: '-1'", false],
 [["one", "two"], "extra operand 'two'", true],
] as const) test(`base64 usage failure: ${args.join(" ")}`, async () => {
 let stdout = "", stderr = "";
 const fs = createMemoryFuseFileSystem();
 try {
  const result = await createBase64Command().execute({
   command: "base64", ...createCommandArguments(args), cwd: "/", env: {}, fs,
   stdin: { [Symbol.asyncIterator]() { assert.fail("usage error consumed stdin"); } },
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
   exitCode: 1, stdout: "",
   stderr: `base64: ${diagnostic}\n${hint ? "Try 'base64 --help' for more information.\n" : ""}`,
  });
 } finally { await fs.destroy(); }
});

test("base64 still encodes valid input without wrapping", async () => {
 let stdout = "", stderr = "";
 const fs = createMemoryFuseFileSystem();
 try {
  const result = await createBase64Command().execute({
   command: "base64", ...createCommandArguments(["-w0"]), cwd: "/", env: {}, fs,
   stdin: toByteSource("foo"),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "Zm9v", stderr: "" });
 } finally { await fs.destroy(); }
});
