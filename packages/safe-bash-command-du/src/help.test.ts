import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { helpText } from "./arguments.js";
import { run, trace } from "./test-helpers.js";

for (const args of [
  ["--help", "--bad"],
  ["--help", "-as"],
  ["-as", "--help"],
  ["--time", "--time-style=bad", "--help"],
  ["--files0-from=missing", "operand", "--help"],
  ["--hel", "--bad"],
]) {
  test(`help stops option processing: ${args.join(" ")}`, async () => {
    const checked = trace(createMemoryFuseFileSystem());
    const result = await run(args, {}, { fs: checked.fs });
    assert.deepEqual(result, { exitCode: 0, stdout: helpText, stderr: "" });
    assert.deepEqual(checked.calls, []);
  });
}

for (const args of [["--bad", "--help"], ["--max-depth=bad", "--help"], ["--help=value"]]) {
  test(`invalid options before help still fail: ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.length > 0);
  });
}

test("help after -- is a file operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--help", new Uint8Array(3));
  assert.deepEqual(await run(["-b", "--", "--help"], {}, { fs }), {
    exitCode: 0, stdout: "3\t--help\n", stderr: "",
  });
});

for (const limits of [{ maxArguments: 1 }, { maxArgumentBytes: 7 }, { maxSteps: 8 }]) {
  test(`help admits all supplied arguments under ${JSON.stringify(limits)}`, async () => {
    const checked = trace(createMemoryFuseFileSystem());
    const result = await run(["--help", "é"], { limits }, { fs: checked.fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /limit exceeded/u);
    assert.deepEqual(checked.calls, []);
  });
}

test("help output respects the shared output budget", async () => {
  const maxOutputBytes = Buffer.byteLength(helpText);
  assert.deepEqual(await run(["--help", "--bad"], { limits: { maxOutputBytes } }), {
    exitCode: 0, stdout: helpText, stderr: "",
  });
  for (const limit of [1, maxOutputBytes - 1]) {
    const result = await run(["--help", "--bad"], { limits: { maxOutputBytes: limit } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(Buffer.byteLength(result.stdout + result.stderr) <= limit);
  }
});
