import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import { parse, ParsedArguments } from "./options.js";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  for (const name of ["a.rs", "b.custom", "c.txt"]) {
    await writeFuseFile(fs, `/work/${name}`, new TextEncoder().encode("needle\n"));
  }
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createRgCommand(maxOutputBytes === undefined ? {} : { maxOutputBytes }).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded ripgrep type-filter behavior: definitions are ordered, selections
// use the final catalogue, and listing sorts/deduplicates names and globs.
for (const [args, stdout] of [
  [["--type-add", "custom:*.custom", "-tcustom", "needle"], "b.custom:needle\n"],
  [["-tcustom", "--type-add=custom:*.custom", "--files"], "b.custom\n"],
  [["--type-add", "rust:*.custom", "-trust", "--files"], "a.rs\nb.custom\n"],
  [["--type-clear=rust", "--type-add", "rust:*.custom", "-trust", "--files"], "b.custom\n"],
  [["--type-add", "custom:include:rust,txt", "-tcustom", "--files"], "a.rs\nc.txt\n"],
  [["--type-add", "custom:*.custom", "-Tcustom", "--files"], "a.rs\nc.txt\n"],
  [["--type-add", "custom:*.custom", "-tall", "--files"], "a.rs\nb.custom\nc.txt\n"],
  [["-trust", "needle"], "a.rs:needle\n"],
] as const) {
  test(`file types: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run([...args]), { exitCode: 0, stdout, stderr: "" });
  });
}

test("type list needs no pattern, applies edits, sorts and deduplicates globs", async () => {
  const result = await run(["--type-list", "--type-clear", "rust", "--type-add", "custom:*.z", "--type-add", "custom:*.a", "--type-add", "custom:*.z"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = result.stdout.trimEnd().split("\n");
  assert.ok(lines.includes("custom: *.a, *.z"));
  assert.ok(lines.includes("txt: *.txt"));
  assert.ok(!lines.some(line => line.startsWith("rust:")));
  assert.deepEqual(lines, [...lines].sort());
});

test("type edits are ordered and isolated between parses", () => {
  const target = new ParsedArguments();
  parse(["--type-add", "custom:*.custom", "--type-clear", "custom", "--type-list"], target);
  assert.throws(() => parse(["-tcustom", "--files"], target), /unrecognized file type/);
  assert.doesNotThrow(() => parse(["-trust", "--files"], target));
});

for (const args of [
  ["--type-add"], ["--type-clear"], ["--type-add", "bad"],
  ["--type-add", "all:*.x"], ["--type-add", "bad-name:*.x"],
  ["--type-add", "custom:include:missing"],
  ["--type-clear", "rust", "-trust", "--files"],
]) {
  test(`invalid type options: ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}

test("type listing retains the output budget", async () => {
  const result = await run(["--type-list"], 4);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /output.*limit/);
  assert.equal(result.stdout, "");
});

test("repeated self-inclusion does not multiply stored globs", () => {
  const result = parse(["--type-add", "custom:*.custom", ...Array.from({ length: 4 }, () => ["--type-add", "custom:include:custom,custom"]).flat(), "--type-list"]);
  assert.deepEqual(result.fileTypes?.custom, ["*.custom"]);
});
