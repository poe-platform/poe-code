import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";
import { AwkParser } from "./awk-syntax.js";

// Compact GNU awk 5.2.1 results: undefined calls fail only when evaluated.
for (const [program, exitCode, stdout, output, missing = "missing"] of [
  ['BEGIN{print "written">"out";if(0)missing()}', 0, "", "written\n"],
  ['BEGIN{print 0 && missing(), 1 || missing(), 1 ? 3 : missing()}', 0, "0 1 3\n", "sentinel"],
  ['function unused(){missing()} BEGIN{print "ok"}', 0, "ok\n", "sentinel"],
  ['BEGIN{print f(2)} function f(x){return x+1}', 0, "3\n", "sentinel"],
  ['BEGIN{print "oops">"out";missing(1);print "unreachable"}', 2, "", "oops\n"],
  ['BEGIN{print ord("A")}', 2, "", "sentinel", "ord"],
  ['BEGIN{print chr(65)}', 2, "", "sentinel", "chr"],
  ['BEGIN{print ord(2)} function ord(x){return x+1}', 0, "3\n", "sentinel"],
] as const) test(`undefined function evaluation: ${program}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/out", new TextEncoder().encode("sentinel"));
    const argumentValues = createCommandArguments([program]);
    let actualStdout = "", stderr = "";
    const result = await createAwkCommand().execute({
      command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, exitCode, stderr);
    assert.equal(actualStdout, stdout);
    assert.equal(stderr, exitCode === 0 ? "" : `awk: unsupported function '${missing}'\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), output);
  } finally { await fs.destroy(); }
});

test("unresolved user functions are portable, while builtin validation remains eager", () => {
  for (const compatibility of ["posix", "traditional"] as const) {
    assert.doesNotThrow(() => new AwkParser("BEGIN{if(0)missing()}", undefined, undefined, undefined, { compatibility }).parse());
  }
  for (const program of ["BEGIN{if(0)sqrt()}", "BEGIN{if(0)f(1,2)} function f(x){}"])
    assert.throws(() => new AwkParser(program).parse(), /invalid argument count/);
});
