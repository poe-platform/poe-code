import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

// Recorded GNU bc 1.07.1 stdout/status and diagnostic presence. Diagnostic
// wording and bytecode addresses are deliberately not part of this contract.
for (const [name, program, expectedStdout, diagnostic] of [
  ["scalar parameters", "define f(a,a) { return a; }\nf(1,2)\n4\n", "4\n", true],
  ["array parameters", "x[0]=1;y[0]=2\ndefine f(a[],a[]) { return a[0]; }\nf(x[],y[])\n4\n", "4\n", true],
  ["value/reference parameters", "x[0]=1;y[0]=2\ndefine f(a[],*a[]) { return a[0]; }\nf(x[],y[])\n4\n", "4\n", true],
  ["reference/value parameters", "x[0]=1;y[0]=2\ndefine f(*a[],a[]) { return a[0]; }\nf(x[],y[])\n4\n", "4\n", true],
  ["reference parameters", "x[0]=1;y[0]=2\ndefine f(*a[],*a[]) { return a[0]; }\nf(x[],y[])\n4\n", "4\n", true],
  ["scalar autos", "define f() { auto a,a; a=3; return a; }\nf()\n4\n", "4\n", true],
  ["array autos", "define f() { auto a[],a[]; a[0]=3; return a[0]; }\nf()\n4\n", "4\n", true],
  ["scalar overlap", "define f(a) { auto a; return a; }\nf(3)\n4\n", "4\n", true],
  ["array overlap", "x[0]=3\ndefine f(a[]) { auto a[]; return a[0]; }\nf(x[])\n4\n", "4\n", true],
  ["reference overlap", "x[0]=3\ndefine f(*a[]) { auto a[]; return a[0]; }\nf(x[])\n4\n", "4\n", true],
  ["invalid redefinition", "define f(a) { return a+10; }\ndefine f(a,a) { return a; }\nf(3)\n4\n", "13\n4\n", true],
  ["invalid auto redefinition", "define f(a) { return a+10; }\ndefine f(a) { auto a; return a; }\nf(3)\n4\n", "13\n4\n", true],
  ["multiline recovery", "a=7\ndefine f(a) {\nauto a;\na=9\nreturn a\n}\nf(3)\na\n4\n", "7\n4\n", true],
  ["multiline parameter recovery", "a=7\ndefine f(a,a)\n{\na=9\nreturn a\n}\nf(1,2)\na\n4\n", "7\n4\n", true],
  ["parameter namespaces", "x[0]=2\ndefine f(a,a[]) { return a+a[0]; }\nf(3,x[])\n4\n", "5\n4\n", false],
  ["reference parameter namespaces", "x[0]=2\ndefine f(a,*a[]) { a[0]+=a; return a[0]; }\nf(3,x[])\nx[0]\n4\n", "5\n5\n4\n", false],
  ["scalar parameter and array auto", "define f(a) { auto a[]; a[0]=2; return a+a[0]; }\nf(3)\n4\n", "5\n4\n", false],
  ["array parameter and scalar auto", "x[0]=2\ndefine f(a[]) { auto a; a=3; return a+a[0]; }\nf(x[])\n4\n", "5\n4\n", false],
  ["auto namespaces", "define f() { auto a,a[]; a=3;a[0]=2;return a+a[0]; }\nf()\n4\n", "5\n4\n", false],
  ["separate functions", "define f(a) { auto b; b=2; return a+b; }\ndefine g(a) { auto b; b=3; return a+b; }\nf(1);g(1)\n4\n", "3\n4\n4\n", false],
  ["valid definition after error", "define f(a,a) { return a; }\ndefine f(a) { auto b; b=2; return a+b; }\nf(3)\n4\n", "5\n4\n", true],
] as const) {
  for (const chunkSize of [1, program.length]) {
    test(`bc function bindings: ${name}, ${chunkSize}-byte chunks`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "";
      const bytes = Buffer.from(program);
      const stdin = (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          yield bytes.subarray(offset, offset + chunkSize);
        }
      })();
      try {
        const result = await createBcCommand().execute({
          command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {}, fs, stdin,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          signal: new AbortController().signal,
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, diagnostic: stderr !== "" }, {
          exitCode: 0, stdout: expectedStdout, diagnostic,
        });
      } finally { await fs.destroy(); }
    });
  }
}
