import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc rejects leading underscores and retains valid names", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", { stdin: "_x=7;_x\nx_1=2;x_1\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2\n");
  assert.equal(result.stderr, "(standard_in) 1: illegal character: _\n(standard_in) 1: illegal character: _\n");
});

test("bundled bc recovers from lexical and runtime errors through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/calculations.bc", new TextEncoder().encode("1\n@\n2\n"));
  const shell = new Shell({ fs }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc /calculations.bc", {
    stdin: "x=7\nx=8; missing(); x=9\nx\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1\n2\n8\n");
  assert.equal(result.stderr, "/calculations.bc 2: illegal character: @\nbc: Runtime error (func=(main)): Function missing not defined.\n");
});

test("bundled bc rejects negative array subscripts and continues after setting warnings", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: "a[0]=7\na[-1]=8; 99\na[0]\nscale=-1; scale; 2+2\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "7\n0\n4\n");
  assert.equal(result.stderr, "bc: Runtime error (func=(main)): Array a subscript out of bounds.\nbc: Runtime warning (func=(main)): negative scale, set to 0\n");
});

test("bundled bc distinguishes modulo and division errors while recovering", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: "x=2\nx%=0;9\n7\n1/0;9\n8\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "7\n8\n");
  assert.equal(result.stderr, "bc: Runtime error (func=(main)): Modulo by zero\nbc: Runtime error (func=(main)): Divide by zero\n");
});

test("bundled bc recovers from user-function argument count errors", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: "define f(x){return(x)}\nf(1,2);9\n4\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "4\n");
  assert.equal(result.stderr, "bc: Runtime error (func=(main)): Function f argument count mismatch.\n");
});
