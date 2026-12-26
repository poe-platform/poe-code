import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

// Recorded GNU bc 1.07.1 stdout/status and diagnostic presence, except the
// explicitly documented redefinition recovery below.
for (const [name, program, expectedStdout, diagnostic] of [
  ["after assignment", "define f() { a=1;auto b;b=2;return a+b; }\nf()\n4\n", "4\n", true],
  ["after print", "define f() { print \"wrong\";auto a;return a; }\nf()\n4\n", "4\n", true],
  ["second declaration", "define f() { auto a;auto b;return a+b; }\nf()\n4\n", "4\n", true],
  ["top level", "auto a\n4\n", "4\n", true],
  ["top-level line effects", "a=7\na=9;auto a\na\n4\n", "7\n4\n", true],
  ["nested declaration", "define f() { {auto a;a=2;} return 3; }\nf()\n4\n", "4\n", true],
  ["conditional declaration", "define f() { if(1) auto a;return 3; }\nf()\n4\n", "4\n", true],
  ["after empty statement", "define f() { ;auto a;return a; }\nf()\n4\n", "4\n", true],
  ["multiline recovery", "a=7\ndefine f() {\na=9\nauto b\nb=2\nreturn a+b\n}\nf()\na\n4\n", "7\n4\n", true],
  ["leading declaration", "define f() { auto a,b;a=1;b=2;return a+b; }\nf()\n4\n", "3\n4\n", false],
  ["without declaration", "define f() { a=1;return a; }\nf()\n4\n", "1\n4\n", false],
  ["nested block", "define f() { auto a;a=1;{a+=2;};return a; }\nf()\n4\n", "3\n4\n", false],
  ["leading blank lines", "define f() {\n\nauto a,b[]\na=1;b[0]=2;return a+b[0]\n}\nf()\n4\n", "3\n4\n", false],
  ["local scalar and array", "a=7;b[0]=8\ndefine f() { auto a,b[];a=1;b[0]=2;return a+b[0]; }\nf()\na;b[0]\n4\n", "3\n7\n8\n4\n", false],
  ["definition after error", "define f() { a=1;auto b;return a; }\ndefine f() { auto a;a=3;return a; }\nf()\n4\n", "3\n4\n", true],
  // Preserve the last valid definition, as required by the command recovery contract.
  ["invalid redefinition", "define f() { return 7; }\ndefine f() { print \"wrong\";auto a;return 8; }\nf()\n4\n", "7\n4\n", true],
] as const) {
  for (const chunkSize of [1, program.length]) {
    test(`bc auto placement: ${name}, ${chunkSize}-byte chunks`, async () => {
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
