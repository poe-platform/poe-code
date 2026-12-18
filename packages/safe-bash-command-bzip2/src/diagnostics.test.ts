import assert from "node:assert/strict";
import test from "node:test";
import cases from "./diagnostics-cases.json" with { type: "json" };
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "./helpers.js";

// Recorded with bzip2 1.0.8, 13-Jul-2019. No native processes run in tests.
for (const reference of cases) {
  test(`bzip2 ${reference.args.join(" ")} reports ${reference.kind} like 1.0.8`, async () => {
    const result = await run("bzip2", reference.args, chunks(Buffer.from(reference.input, "hex")));
    assert.equal(result.exitCode, reference.status);
    assert.equal(result.stdout.toString("hex"), reference.stdout);
    assert.equal(result.stderr, reference.stderr);
  });
}


test("failed file decompression names the intended output and preserves existing files", async () => {
  const fs = createMemoryFuseFileSystem();
  const corrupt = Buffer.from(cases[0]!.input, "hex");
  await writeFuseFile(fs, "/bad.bz2", corrupt);
  await writeFuseFile(fs, "/bad", Buffer.from("existing output"));
  const result = await run("bunzip2", ["-f", "./bad.bz2"], chunks(), { fs });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, cases[0]!.stderr.replace("bzip2:", "bunzip2:")
    .replace("Input file = (stdin), output file = (stdout)", "Input file = ./bad.bz2, output file = ./bad"));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/bad.bz2")), corrupt);
  assert.equal(Buffer.from(await readFuseFile(fs, "/bad")).toString(), "existing output");
});

test("truncated streams include useful guidance without inventing host errno", async () => {
  const truncated = cases.find(reference => reference.kind === "truncated")!;
  const result = await run("bzcat", [], chunks(Buffer.from(truncated.input, "hex")));
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, cases[0]!.stderr
    .replace("bzip2: Data integrity error when decompressing.", "bzcat: Compressed file ends unexpectedly;\n\tperhaps it is corrupted?"));
});

test("file-open diagnostics escape terminal controls in operand names", async () => {
  const result = await run("bzcat", ["missing\u001b[31m"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.ok(result.stderr.startsWith("bzcat: Can't open input file missing"));
  assert.ok(result.stderr.endsWith(": No such file or directory.\n"));
  assert.ok(!result.stderr.includes("\u001b"));
});
