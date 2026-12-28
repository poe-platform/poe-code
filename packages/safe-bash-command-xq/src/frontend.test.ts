import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { XmlQueryError } from "safe-bash-xml-engine/limits";
import { createXqCommand, type XqLimits } from "./index.js";

async function run(args: string[], input = "<root>ok</root>", limits?: Partial<XqLimits>) {
  let stdout = "", stderr = "", reads = 0, closed = false;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--help", new TextEncoder().encode(input));
  const result = await createXqCommand(limits ? { limits } : {}).execute({
    command: "xq", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {
      try { reads++; yield new TextEncoder().encode(input); }
      finally { closed = true; }
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, reads, closed };
}

// kislyuk/yq v3.4.3: the frontend identifies xq; jq remains the filter language.
for (const flag of ["--help", "-h", "-xh", "-ih"]) test(`xq ${flag} describes XML input without reading it`, async () => {
  const result = await run([flag], "<broken>");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("usage: xq [options] <jq filter> [input file...]\n"), result.stdout);
  assert.ok(result.stdout.includes("XML"), result.stdout);
  assert.ok(result.stdout.includes("--version"), result.stdout);
  assert.ok(!result.stdout.includes("Usage:\tjq"), result.stdout);
  assert.equal(result.reads, 0);
});

test("xq --version identifies the frontend compatibility version", async () => {
  const result = await run(["--version"], "<broken>");
  assert.deepEqual(result, { exitCode: 0, stdout: "xq 3.4.3\n", stderr: "", reads: 0, closed: false });
});

for (const flag of ["--help", "--version"]) test(`xq does not interpret ${flag} in an option operand`, async () => {
  const result = await run(["-nr", "--arg", "value", flag, "$value"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, flag + "\n");
  assert.equal(result.stderr, "");
});

test("xq keeps --help as a filename after --", async () => {
  const result = await run(["-r", ".root", "--", "--help"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok\n");
  assert.equal(result.stderr, "");
  assert.equal(result.reads, 0);
});

test("xq owns XML parse errors and closes the input", async () => {
  const result = await run(["."], "<a></b>");
  assert.deepEqual(result, {
    exitCode: 1, stdout: "", stderr: "xq: Invalid XML: mismatched closing tag\n", reads: 1, closed: true,
  });
});

test("xq preserves a neighboring raw XML query", async () => {
  const result = await run(["-r", ".root"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "ok\n", stderr: "", reads: 1, closed: true });
});

for (const [flags, stdout] of [
  [["--indent", "0"], '{\n"root": "ok"\n}\n'],
  [["-c", "--indent", "0"], '{\n"root": "ok"\n}\n'],
  [["--indent", "0", "-c"], '{"root":"ok"}\n'],
] satisfies [string[], string][]) test(`xq forwards ${flags.join(" ")} to jq`, async () => {
  const result = await run([...flags, "."]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, stdout);
});

for (const flag of ["--help", "--version"]) test(`xq bounds ${flag} output before writing`, async () => {
  const result = await run([flag], "", { maxOutputBytes: 1 });
  assert.deepEqual(result, {
    exitCode: 5, stdout: "", stderr: "xq: maxOutputBytes limit exceeded\n", reads: 0, closed: false,
  });
});

test("xq keeps help sink failures intact", async () => {
  const failure = new XmlQueryError("sink failure", 6);
  await assert.rejects(Promise.resolve(createXqCommand().execute({
    command: "xq", args: ["--help"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: { [Symbol.asyncIterator]() { assert.fail("must not read stdin"); } },
    stdout: { async write() { throw failure; } },
    stderr: { async write() { assert.fail("must not replace a sink failure with a diagnostic"); } },
  })), error => error === failure);
});
