import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBasencCommand } from "./index.js";

test("basenc help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createBasencCommand().execute({
  command: "basenc", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.includes("--base58"));
});

for (const encoding of ["base58", "base64url", "base16", "base32", "base32hex", "base2msbf", "base2lsbf", "z85"]) {
 test(`basenc ${encoding} counts ignored garbage against the input limit`, async () => {
  let stderr = "";
  const values = createCommandArguments([`--${encoding}`, "-di"]);
  const result = await createBasencCommand({ limits: { maxInputBytes: 2 } }).execute({
   command: "basenc", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource("~~~"),
   stdout: { async write() { assert.fail("unexpected output"); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /input limit exceeded/u);
 });
}

test("basenc usage diagnostics include matching options and GNU help guidance", async () => {
 const values = createCommandArguments(["--base6"]);
 let stderr = "";
 const result = await createBasencCommand().execute({
  command: "basenc", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(),
  stdin: { [Symbol.asyncIterator]() { assert.fail("usage error consumed stdin"); } },
  stdout: { async write() { assert.fail("usage error wrote stdout"); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.deepEqual([result.exitCode, stderr], [1,
  "basenc: option '--base6' is ambiguous; possibilities: '--base64' '--base64url'\nTry 'basenc --help' for more information.\n"]);
});
