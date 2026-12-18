import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";
import { helpText } from "./options.js";

async function run(args: readonly string[], options: ColumnCommandsOptions = {}) {
  let stdout = "", stderr = "", opens = 0, pulls = 0;
  const fs = createMemoryFuseFileSystem();
  fs.open = async () => { opens++; throw new Error("unexpected file open"); };
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { pulls++; yield new Uint8Array(); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(opens, 0, "help must not open files");
  assert.equal(pulls, 0, "help must not pull stdin");
  return { ...result, stdout, stderr };
}

// util-linux 2.39.3 column.c calls usage immediately upon encountering help.
for (const args of [
  ["--help", "--bad"], ["-h", "-t", "-x"], ["-h?"],
  ["-t", "-x", "--help"], ["-txh"], ["-N", "A", "--help"],
  ["-C", "name=A", "-N", "B", "--help"], ["-s", ":", "--help"],
  ["-J", "--help"], ["--help", "-C", "unsupported", "--columns=bad"],
]) {
  test(`column help skips remaining option semantics: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(["/unopened", "-", ...args]), {
      exitCode: 0, stdout: helpText, stderr: "",
    });
  });
}

for (const args of [["--bad", "--help"], ["-?h"], ["--columns=bad", "--help"], ["--help=value"]]) {
  test(`column help preserves earlier option errors: ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}

test("column help admits all argument bytes before skipping option semantics", async () => {
  const args = ["-h", "界"];
  assert.deepEqual(await run(args, { limits: { maxArgumentBytes: 5 } }), {
    exitCode: 0, stdout: helpText, stderr: "",
  });
  const result = await run(args, { limits: { maxArgumentBytes: 4 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("argument limit"));
});

test("column help preserves output and work admission and bounded diagnostics", async () => {
  const bytes = Buffer.byteLength(helpText);
  assert.deepEqual(await run(["-h"], { limits: { maxOutputBytes: bytes, maxSteps: 1 } }), {
    exitCode: 0, stdout: helpText, stderr: "",
  });
  const result = await run(["-h"], { limits: { maxOutputBytes: bytes - 1 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("output limit"));
  const bounded = await run(["--bad", "--help"], { limits: { maxDiagnosticBytes: 12 } });
  assert.equal(bounded.exitCode, 1);
  assert.equal(bounded.stdout, "");
  assert.ok(Buffer.byteLength(bounded.stderr) <= 12);
});
