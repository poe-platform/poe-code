import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTruncateCommand, truncateCommand } from "./index.js";
import { helpText } from "./arguments.js";

for (const [profile, factory] of [["portable", createTruncateCommand], ["retained", truncateCommand]] as const) {
 test(`truncate ${profile} treats explicit undefined quotas as omitted`, () => {
  assert.doesNotThrow(() => factory({ limits: { maxArgumentBytes: undefined, maxArguments: undefined, maxOutputBytes: undefined, maxEntries: undefined } }));
  assert.throws(() => factory({ limits: { maxArgumentBytes: 0 } }), RangeError);
 });
 test(`truncate ${profile} admits more than 4096 arguments unless explicitly bounded`, async () => {
  const values = createCommandArguments(["-c", "-s", "0", ...Array.from({ length: 4096 }, (_, index) => `/missing-${index}`)]);
  for (const maxArguments of [undefined, Infinity, values.args.length, values.args.length - 1]) {
   let diagnostic = "";
   const result = await factory(maxArguments === undefined ? {} : { limits: { maxArguments } }).execute({
    command: "truncate", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() { assert.fail("truncate should not produce output"); } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
   });
   if (maxArguments === values.args.length - 1) {
    assert.equal(result.exitCode, 1);
    assert.match(diagnostic, /argument.*limit exceeded/);
   } else {
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
   }
  }
 });
}

for (const [profile, factory] of [["portable", createTruncateCommand], ["retained", truncateCommand]] as const) {
 for (const option of ["--help", "--version"]) {
  test(`truncate ${profile} ${option} has complete help and identifies Safe Bash`, async () => {
   const values = createCommandArguments([option]);
   let stdout = "", stderr = "";
   const result = await factory().execute({
    command: "truncate", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
   });
   assert.equal(result.exitCode, 0);
   assert.equal(stderr, "");
   if (option === "--help") {
    assert.equal(stdout, helpText);
    assert.ok(stdout.includes("Units are K,M,G,T,P,E,Z,Y,R,Q (powers of 1024) or KB,MB,... (powers of 1000).\n"));
    assert.ok(stdout.includes("Binary prefixes can be used, too: KiB=K, MiB=M, and so on.\n"));
   } else assert.equal(stdout, "truncate (safe-bash; GNU coreutils 9.7 semantics)\n");
  });
 }
}
