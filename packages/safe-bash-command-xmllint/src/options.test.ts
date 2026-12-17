import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

async function run(args: string[], limits = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, xml] of Object.entries({
    "/a.xml": "<root>A</root>", "/b.xml": "<root>B</root>",
    "/--noout": "<root>literal</root>", "/out.xml": "untouched"
  })) await writeFuseFile(fs, path, new TextEncoder().encode(xml));
  let stdout = "", stderr = "";
  const result = await createXmllintCommand({ limits }).execute({
    command: "xmllint", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource("<root>stdin</root>"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides
  });
  return { ...result, stdout, stderr, fs };
}

// libxml2 xmllint accepts options before, between, and after file operands.
for (const args of [
  ["--xpath", "string(/root)", "a.xml", "b.xml"],
  ["a.xml", "--xpath", "string(/root)", "b.xml"],
  ["a.xml", "b.xml", "--xpath", "string(/root)"]
]) test(`global XPath options: ${args.join(" ")}`, async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "A\nB\n");
  assert.equal(result.stderr, "");
});

test("trailing noout validates every operand without output", async () => {
  const result = await run(["a.xml", "b.xml", "--noout"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("trailing output options write only the requested virtual file", async () => {
  const result = await run(["a.xml", "--c14n", "--output", "out.xml"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out.xml")), "<root>A</root>");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/a.xml")), "<root>A</root>");
});

test("double dash ends option parsing even after a file", async () => {
  const result = await run(["a.xml", "--xpath", "string(/root)", "--", "--noout"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "A\nliteral\n");
});

test("stdin remains an operand when options follow it", async () => {
  const result = await run(["-", "--xpath", "string(/root)"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "stdin\n");
});

test("trailing options retain shared input quotas", async () => {
  const result = await run(["a.xml", "b.xml", "--noout"], { maxInputBytes: 20 });
  assert.equal(result.exitCode, 5, result.stderr);
  assert.ok(result.stderr.includes("maxInputBytes"));
  assert.equal(result.stdout, "");
});

for (const flag of ["--xpath", "--encode", "--output"])
  test(`trailing ${flag} requires its value before any document processing`, async () => {
    const result = await run(["a.xml", flag]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("expected"));
  });

// The package's bounded XML profile intentionally excludes native libxml2 modes.
for (const flag of ["--html", "--xmlout", "--shell", "--version", "--stream", "--sax", "--debug", "--debugent", "--debugeval", "--walker", "--chkregister"])
  test(`${flag} is explicitly unsupported before input or output side effects`, async () => {
    for (const args of [[flag, "-"], ["a.xml", "--output", "out.xml", flag]]) {
      const result = await run(args, {}, {
        stdin: { [Symbol.asyncIterator]() { assert.fail("unsupported mode consumed stdin"); } }
      });
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `xmllint: unsupported option ${flag}; see the xmllint package's supported XML profile\n`);
      assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out.xml")), "untouched");
    }
  });
