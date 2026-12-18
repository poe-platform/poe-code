import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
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

// Recorded GNU bc 1.07.1 syntax errors: reject the whole line before evaluating it.
for (const statement of [
  "1 2", '";" 2', '1 ";"', '1 "}"', "{1 2}", "{1} 2", "if(1) 1 2", "while(0) {} 2",
  "sqrt()", "sqrt(4,9)", "length()", "length(1,2)", "scale()", "scale(1,2)",
  "read(1)", "if(0) sqrt()", "sqrt(x++,9)",
]) {
  test(`bc rejects malformed statements without side effects: ${statement}`, async () => {
    assert.deepEqual(await evaluate(`x=7\nx=9; ${statement}\nx\n2\n`), {
      exitCode: 0, stdout: "7\n2\n", stderr: "(standard_in) 2: syntax error\n",
    });
  });
}

for (const tail of ["{ 2", "{ x=9; 2", "{ { 2 }", "define f() { 2"]) {
  test(`bc rejects incomplete blocks at EOF: ${tail}`, async () => {
    assert.deepEqual(await evaluate(`1\n${tail}`), {
      exitCode: 0, stdout: "1\n", stderr: "(standard_in) 2: syntax error\n",
    });
  });
}

for (const tail of ['"unfinished', 'print "unfinished']) {
  test(`bc rejects unterminated strings: ${tail}`, async () => {
    assert.deepEqual(await evaluate(`1\nx=9; ${tail}`), {
      exitCode: 0, stdout: "1\n", stderr: '(standard_in) 2: illegal character: "\n',
    });
  });
}

test("bc retains separated statements, nested blocks, strings and builtin calls", async () => {
  assert.deepEqual(await evaluate('1;2\n{3;{4};5}\nif(1) 6;7\nsqrt(4);length(123);scale(1.20)\n"ok";print "!"\n'), {
    exitCode: 0, stdout: "1\n2\n3\n4\n5\n6\n7\n2\n3\n2\nok!", stderr: "",
  });
});
