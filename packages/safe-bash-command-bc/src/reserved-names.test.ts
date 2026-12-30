import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

// Recorded GNU bc 1.07.1 stdout/status and diagnostic presence. Diagnostic
// wording and bytecode addresses are deliberately not part of this contract.
for (const [name, program, expectedStdout, diagnostic] of [
  ["auto-scale", "define f() {auto scale; return(7);}\nf();9\n", "", true],
  ["parameter-scale", "define f(scale) {return(7);}\nf(2);9\n", "", true],
  ["function-scale", "define scale(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-ibase", "define f() {auto ibase; return(7);}\nf();9\n", "", true],
  ["parameter-ibase", "define f(ibase) {return(7);}\nf(2);9\n", "", true],
  ["function-ibase", "define ibase(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-obase", "define f() {auto obase; return(7);}\nf();9\n", "", true],
  ["parameter-obase", "define f(obase) {return(7);}\nf(2);9\n", "", true],
  ["function-obase", "define obase(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-last", "define f() {auto last; return(7);}\nf();9\n", "", true],
  ["parameter-last", "define f(last) {return(7);}\nf(2);9\n", "", true],
  ["function-last", "define last(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-sqrt", "define f() {auto sqrt; return(7);}\nf();9\n", "", true],
  ["parameter-sqrt", "define f(sqrt) {return(7);}\nf(2);9\n", "", true],
  ["function-sqrt", "define sqrt(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-length", "define f() {auto length; return(7);}\nf();9\n", "", true],
  ["parameter-length", "define f(length) {return(7);}\nf(2);9\n", "", true],
  ["function-length", "define length(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-read", "define f() {auto read; return(7);}\nf();9\n", "", true],
  ["parameter-read", "define f(read) {return(7);}\nf(2);9\n", "", true],
  ["function-read", "define read(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-if", "define f() {auto if; return(7);}\nf();9\n", "", true],
  ["parameter-if", "define f(if) {return(7);}\nf(2);9\n", "", true],
  ["function-if", "define if(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-while", "define f() {auto while; return(7);}\nf();9\n", "", true],
  ["parameter-while", "define f(while) {return(7);}\nf(2);9\n", "", true],
  ["function-while", "define while(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-for", "define f() {auto for; return(7);}\nf();9\n", "", true],
  ["parameter-for", "define f(for) {return(7);}\nf(2);9\n", "", true],
  ["function-for", "define for(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-break", "define f() {auto break; return(7);}\nf();9\n", "", true],
  ["parameter-break", "define f(break) {return(7);}\nf(2);9\n", "", true],
  ["function-break", "define break(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-continue", "define f() {auto continue; return(7);}\nf();9\n", "", true],
  ["parameter-continue", "define f(continue) {return(7);}\nf(2);9\n", "", true],
  ["function-continue", "define continue(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-return", "define f() {auto return; return(7);}\nf();9\n", "", true],
  ["parameter-return", "define f(return) {return(7);}\nf(2);9\n", "", true],
  ["function-return", "define return(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-auto", "define f() {auto auto; return(7);}\nf();9\n", "", true],
  ["parameter-auto", "define f(auto) {return(7);}\nf(2);9\n", "", true],
  ["function-auto", "define auto(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-define", "define f() {auto define; return(7);}\nf();9\n", "", true],
  ["parameter-define", "define f(define) {return(7);}\nf(2);9\n", "", true],
  ["function-define", "define define(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-else", "define f() {auto else; return(7);}\nf();9\n", "", true],
  ["parameter-else", "define f(else) {return(7);}\nf(2);9\n", "", true],
  ["function-else", "define else(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-print", "define f() {auto print; return(7);}\nf();9\n", "", true],
  ["parameter-print", "define f(print) {return(7);}\nf(2);9\n", "", true],
  ["function-print", "define print(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-halt", "define f() {auto halt; return(7);}\nf();9\n", "", true],
  ["parameter-halt", "define f(halt) {return(7);}\nf(2);9\n", "", true],
  ["function-halt", "define halt(x) {return(x+1);}\n9\n", "9\n", true],
  ["auto-void", "define f() {auto void; return(7);}\nf();9\n", "", true],
  ["parameter-void", "define f(void) {return(7);}\nf(2);9\n", "", true],
  ["function-void", "define void(x) {return(x+1);}\n9\n", "9\n", true],
  ["redefine-auto-scale", "define f() {return(11);}\ndefine f() {auto scale;return(7);}\nf();9\n", "", true],
  ["redefine-parameter-scale", "define f() {return(11);}\ndefine f(scale) {return(7);}\nf();9\n", "11\n9\n", true],
  ["redefine-auto-ibase", "define f() {return(11);}\ndefine f() {auto ibase;return(7);}\nf();9\n", "", true],
  ["redefine-parameter-ibase", "define f() {return(11);}\ndefine f(ibase) {return(7);}\nf();9\n", "11\n9\n", true],
  ["redefine-auto-sqrt", "define f() {return(11);}\ndefine f() {auto sqrt;return(7);}\nf();9\n", "", true],
  ["redefine-parameter-sqrt", "define f() {return(11);}\ndefine f(sqrt) {return(7);}\nf();9\n", "11\n9\n", true],
  ["redefine-auto-if", "define f() {return(11);}\ndefine f() {auto if;return(7);}\nf();9\n", "", true],
  ["redefine-parameter-if", "define f() {return(11);}\ndefine f(if) {return(7);}\nf();9\n", "11\n9\n", true],
  ["valid-auto-x", "define f() {auto x; x=7;return(x);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-x", "define f(x) {return(x+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-auto-s", "define f() {auto s; s=7;return(s);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-s", "define f(s) {return(s+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-auto-a", "define f() {auto a; a=7;return(a);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-a", "define f(a) {return(a+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-auto-scalex", "define f() {auto scalex; scalex=7;return(scalex);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-scalex", "define f(scalex) {return(scalex+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-auto-ibase_1", "define f() {auto ibase_1; ibase_1=7;return(ibase_1);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-ibase_1", "define f(ibase_1) {return(ibase_1+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-auto-read_value", "define f() {auto read_value; read_value=7;return(read_value);}\nf();9\n", "7\n9\n", false],
  ["valid-parameter-read_value", "define f(read_value) {return(read_value+1);}\nf(2);9\n", "3\n9\n", false],
  ["valid-special-77", "define s(x) {return(x+1);}\ns(2);9\n", "3\n9\n", false],
  ["valid-special-78", "define f(a,a[]) {return(a+a[0]);}\na[0]=7;f(2,a[]);9\n", "9\n9\n", false],
  ["valid-special-79", "define f(a) {auto a[];a[0]=3;return(a+a[0]);}\nf(2);9\n", "5\n9\n", false],
  ["auto recovery", "define f() {return(11);}\ndefine f() {auto scale;return(7);}\nf();9\nf();8\n4\n", "11\n8\n4\n", true],
  ["multiline auto recovery", "define f() {return(11);}\ndefine f() {\nauto scale;\nreturn(7);\n}\nf();9\nf();8\n4\n", "11\n9\n11\n8\n4\n", true],
  ["auto recovery without trailing separator", "define f() {return(11);}\ndefine f() {auto scale;return(7)}\nf();9\n4\n", "11\n9\n4\n", true],
  ["array parameter", "define f(scale[]) {return(7);}\nf(a[]);9\n4\n", "4\n", true],
  ["reference parameter", "define f(*scale[]) {return(7);}\nf(a[]);9\n4\n", "4\n", true],
  ["array auto", "define f() {auto scale[];return(7);}\nf();9\n4\n", "4\n", true],
  ["later parameter", "define f(a,scale) {return(7);}\nf(1,2);9\n4\n", "4\n", true],
  ["later auto", "define f() {auto a,scale;return(7);}\nf();9\n4\n", "4\n", true],
  ["void function", "define void f(x) {print x;}\nf(3);9\n", "39\n", false],
  ["near function", "define scalex(ibase_1) {return(ibase_1+1);}\nscalex(2);9\n", "3\n9\n", false],
  ["reference namespaces", "define f(a,*a[]) {a[0]+=a;return(a[0]);}\na[0]=7;f(2,a[]);a[0];9\n", "9\n9\n9\n", false],
] as const) {
  for (const chunkSize of [1, program.length]) {
    test(`bc declaration names: ${name}, ${chunkSize}-byte chunks`, async () => {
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
