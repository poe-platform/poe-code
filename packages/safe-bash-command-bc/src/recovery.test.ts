import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(
  program: string,
  options: Parameters<typeof createBcCommand>[0] = {},
  args: string[] = [],
  context: Partial<CommandContext> = {},
) {
  const stdin = createBytePipe(), stdout = createBytePipe(), stderr = createBytePipe();
  await stdin.writable.write(new TextEncoder().encode(program));
  await stdin.close();
  const result = await createBcCommand(options).execute({
    command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: stdin.readable,
    stdout: stdout.writable, stderr: stderr.writable, signal: new AbortController().signal,
    ...context,
  });
  await stdout.close();
  await stderr.close();
  const read = async (source: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of source) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  };
  return { exitCode: result.exitCode, stdout: await read(stdout.readable), stderr: await read(stderr.readable) };
}

// Recorded GNU bc 1.07.1 output/status; runtime diagnostics name the function
// without inventing a GNU bytecode address for this AST interpreter.
for (const [program, stdout, stderr] of [
  ["1\n@\n2\n", "1\n2\n", "(standard_in) 2: illegal character: @\n"],
  ["x=7\nx=9; @; 99\nx\n", "7\n", "(standard_in) 2: illegal character: @\n"],
  ["1\n@@\n2\n", "1\n2\n", "(standard_in) 2: illegal character: @\n(standard_in) 2: illegal character: @\n"],
  ["x=7\n{\n@\nx=9\n}\nx\n", "7\n", "(standard_in) 3: illegal character: @\n"],
  ["1\nmissing(0); 99\n2\n", "1\n2\n", "bc: Runtime error (func=(main)): Function missing not defined.\n"],
  ["x=7\nx=8; missing(); x=9\nx\n", "8\n", "bc: Runtime error (func=(main)): Function missing not defined.\n"],
  ["1; 1/0; 99\n2\n", "1\n2\n", "bc: Runtime error (func=(main)): Divide by zero\n"],
  ["define f() { return 1/0; }\ndefine g() { return f(); }\ng()\n2\n", "2\n", "bc: Runtime error (func=f): Divide by zero\n"],
  ["x=7\ndefine f(x) { missing(); }\nf(2); x=9\nx\n", "7\n", "bc: Runtime error (func=f): Function missing not defined.\n"],
  ["1\n2+*3\n4\n", "1\n4\n", "(standard_in) 2: syntax error\n"],
  ['1\n"@"\n2\n', "1\n@2\n", ""],
] as const) {
  test(`bc recovers at the next input line: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr });
  });
}

test("bc diagnostics identify each file and reset line numbers for stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first.bc", new TextEncoder().encode("1\n@\n2\n"));
  await writeFuseFile(fs, "/second.bc", new TextEncoder().encode("3+*4\n5\n"));
  assert.deepEqual(await evaluate("@\n6\n", {}, ["first.bc", "/second.bc"], { fs }), {
    exitCode: 0, stdout: "1\n2\n5\n6\n",
    stderr: "first.bc 2: illegal character: @\n/second.bc 1: syntax error\n(standard_in) 1: illegal character: @\n",
  });
});

test("bc resource errors still stop subsequent lines after recovery", async () => {
  const result = await evaluate("1\n@\n2^5\n99\n", { maxExponent: 4 });
  assert.deepEqual(result, {
    exitCode: 1, stdout: "1\n",
    stderr: "(standard_in) 2: illegal character: @\nbc: exponent exceeds maximum limit (4)\n",
  });
});

test("bc continues after an unavailable scalar function receives an array", async () => {
  const result = await evaluate("sqrt(x[])\n2\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2\n");
  assert.notEqual(result.stderr, "");
});

for (const tail of ["/* unfinished", '"unfinished']) {
  test(`bc retains completed output before an unterminated token: ${tail}`, async () => {
    const result = await evaluate(`1\n${tail}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "1\n");
    assert.notEqual(result.stderr, "");
  });
}
