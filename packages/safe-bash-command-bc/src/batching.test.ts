import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(program: string, options: Parameters<typeof createBcCommand>[0] = {}, args: string[] = [], context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createBcCommand(options).execute({
      command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdin: toByteSource(program), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...context,
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Five tokens per prefix statement place the following cases on either side of a batch boundary.
for (const count of [204, 205]) {
  const prefix = "a=1;\n".repeat(count);
  for (const [name, tail, stdout, diagnostic] of [
    ["long blocks", `{${"a+=1;".repeat(700)}}\na\n`, "701\n", ""],
    ["same-line statements", `${"a+=1;".repeat(700)}a\n`, "701\n", ""],
    ["separators", `${";\n".repeat(2000)}a\n`, "1\n", ""],
    ["comments", `/*${"comment\n".repeat(1100)}*/a\n`, "1\n", ""],
    ["definitions", `define f(x) {\n${"x+=1;".repeat(700)}\nreturn(x)\n}\nf(2)\n`, "702\n", ""],
    ["same-line lexical errors", `${"a=9;".repeat(700)}@\na\n`, "1\n", `${count + 1}: illegal character: @\n`],
    ["nested block recovery", `{\n{${"a=9;".repeat(700)}@\n}\na=8\n}\na\n`, "1\n", `${count + 2}: illegal character: @\n`],
    ["syntax recovery", `{${"a=9;".repeat(700)}1+\n}\na\n`, "1\n", `${count + 2}: syntax error\n`],
    ["quit", "a\nquit\n@\n2\n", "1\n", ""],
    ["continuations", "a=1\\\n2\na\n@\n", "12\n", `${count + 4}: illegal character: @\n`],
    ["unterminated comments", "a\n/* unfinished", "1\n", `${count + 2}: unterminated comment\n`],
  ]) {
    test(`bc preserves ${name} after ${count} statements`, async () => {
      assert.deepEqual(await evaluate(prefix + tail), {
        exitCode: 0, stdout, stderr: diagnostic ? `(standard_in) ${diagnostic}` : "",
      });
    });
  }
}

test("bc looks across batches without moving the diagnostic line", async () => {
  // The opening brace is token 1023 and its following newline is token 1024.
  const prefix = ";".repeat(1019);
  assert.deepEqual(await evaluate(prefix + "define f() {\nreturn(2)\n}\nf()\n", {}, ["-s"]), {
    exitCode: 0, stdout: "2\n", stderr: "",
  });
  assert.deepEqual(await evaluate(prefix + "define f() {/*\n*/2}\nf()\n", {}, ["-w"]), {
    exitCode: 0, stdout: "2\n0\n", stderr: "(standard_in) 1: (Warning) End of line required\n",
  });
});

for (const flag of ["-s", "-w"]) {
  test(`bc preserves ${flag} rejection and comment lines across batches`, async () => {
    const prefix = "a=1;\n".repeat(205);
    const result = await evaluate(prefix + "a=9;".repeat(700) + "print a\na\n# comment\na\n", {}, [flag]);
    assert.deepEqual(result, flag === "-s" ? {
      exitCode: 0, stdout: "1\n1\n",
      stderr: "(standard_in) 206: Error: print statement\n(standard_in) 208: Error: # comment\n",
    } : {
      exitCode: 0, stdout: "99\n9\n", stderr: "(standard_in) 206: (Warning) print statement\n",
    });
  });
}

for (const mode of ["stdin", "file", "expression"] as const) {
  test(`bc batches ${mode} input and preserves input, output and work limits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const program = "a=1;\n".repeat(700) + "a\na\n";
    await writeFuseFile(fs, "/input", new TextEncoder().encode(program));
    const args = mode === "stdin" ? [] : mode === "file" ? ["/input"] : ["-e", program];
    const stdin = mode === "stdin" ? program : "";
    try {
      assert.deepEqual(await evaluate(stdin, {}, args, { fs }), { exitCode: 0, stdout: "1\n1\n", stderr: "" });
      assert.deepEqual(await evaluate(stdin, { maxInputBytes: program.length - 1 }, args, { fs }), {
        exitCode: 1, stdout: "", stderr: `bc: ${mode === "expression" ? "bc program exceeds maximum input size" : "input exceeds maximum size"} (${program.length - 1} bytes)\n`,
      });
      assert.deepEqual(await evaluate(stdin, { maxOutputBytes: 2 }, args, { fs }), {
        exitCode: 1, stdout: "1\n", stderr: "bc: output exceeds maximum size (2 bytes)\n",
      });
      assert.deepEqual(await evaluate(stdin, { maxSteps: 1500 }, args, { fs }), {
        exitCode: 1, stdout: "", stderr: "bc: bc execution exceeded maximum step limit (1500)\n",
      });
    } finally { await fs.destroy(); }
  });
}

test("bc read retains stdin ownership after multiple token batches", async () => {
  const fs = createMemoryFuseFileSystem();
  const program = "a=1;\n".repeat(700) + "a=read(); a*2\n";
  await writeFuseFile(fs, "/input", new TextEncoder().encode(program));
  try {
    assert.deepEqual(await evaluate("7\n3+1\n", {}, ["/input"], { fs }), { exitCode: 0, stdout: "14\n4\n", stderr: "" });
    assert.deepEqual(await evaluate("7\n", {}, ["-e", program]), { exitCode: 0, stdout: "14\n", stderr: "" });
  } finally { await fs.destroy(); }
});

test("bc propagates cancellation after recovering across token batches", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel after recovery");
  await assert.rejects(evaluate("a=1;\n".repeat(700) + "@\n99\n", {}, [], {
    signal: controller.signal,
    stderr: { async write() { controller.abort(reason); } },
    stdout: { async write() { assert.fail("must not write after cancellation"); } },
  }), error => error === reason);
});
