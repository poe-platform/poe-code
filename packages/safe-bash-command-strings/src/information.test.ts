import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createStringsCommand, type StringsLimits } from "./index.js";

async function run(args: string[], files: Record<string, string> = {}, limits: Partial<StringsLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  let stdout = "", stderr = "";
  const result = await createStringsCommand({ limits }).execute({
    command: "strings", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource("\0hello\0"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides,
  });
  return { ...result, stdout, stderr };
}

// GNU binutils strings 2.44 documents both short aliases and @file expansion.
for (const option of ["-h", "-H", "--help", "-v", "-V", "--version"]) {
  test(`${option} exits successfully without reading operands or stdin`, async () => {
    const result = await run([option, "/missing", "--invalid"], {}, {}, {
      stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must not be read"); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith(option.toLowerCase().includes("h") ? "Usage: strings " : "strings (safe-bash) "), result.stdout);
  });
}

test("information respects option order, option values and --", async () => {
  assert.equal((await run(["--invalid", "--help"])).exitCode, 1);
  assert.deepEqual(await run(["-s", "--help"]), { exitCode: 0, stdout: "hello--help", stderr: "" });
  assert.deepEqual(await run(["--", "--help"], { "/--help": "literal" }), { exitCode: 0, stdout: "literal\n", stderr: "" });
  assert.ok((await run(["-avH"])).stdout.startsWith("strings (safe-bash) "));
});

test("response files expand nested options, quotes and escapes in place", async () => {
  assert.deepEqual(await run(["@args"], {
    "/args": "-n 2 @nested 'input file' input\\ two",
    "/nested": '-t x -s "|"', "/input file": "\0AB\0", "/input two": "CD\0",
  }), { exitCode: 0, stdout: "      1 AB|      0 CD|", stderr: "" });
  assert.ok((await run(["@args"], { "/args": "--help" })).stdout.startsWith("Usage: strings "));
});

test("unreadable response files remain literal operands and empty files disappear", async () => {
  assert.deepEqual(await run(["@missing"], { "/@missing": "literal" }), { exitCode: 0, stdout: "literal\n", stderr: "" });
  assert.deepEqual(await run(["@empty"], { "/empty": "" }), { exitCode: 0, stdout: "hello\n", stderr: "" });
  assert.deepEqual(await run(["--", "@args"], { "/args": "'--help'", "/--help": "literal" }), { exitCode: 0, stdout: "literal\n", stderr: "" });
});

test("information and response expansion enforce limits", async () => {
  for (const [args, files, limits, label] of [
    [["--help"], {}, { maxOutputBytes: 1 }, "output"],
    [["@a"], { "/a": " ".repeat(50) }, { maxArgumentBytes: 10 }, "argument"],
    [["@a"], { "/a": "@a" }, { maxFiles: 2 }, "file"],
    [["@a"], { "/a": " ".repeat(50) }, { maxSteps: 5 }, "step"],
  ] as const) {
    const result = await run([...args], files, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
  }
});

test("response cycles terminate even without configured limits", async () => {
  const result = await run(["@a"], { "/a": "@a" });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("response file"), result.stderr);
});

test("response reads honor chunk bounds and preserve cancellation with cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/args", new TextEncoder().encode("--help"));
  const controller = new AbortController(), reason = new Error("cancel response read");
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  let released = 0;
  fs.read = async (...args) => {
    assert.ok(args[3] <= 2);
    const bytes = await read(...args);
    controller.abort(reason);
    return bytes;
  };
  fs.release = async (...args) => { released++; await release(...args); };
  await assert.rejects(run(["@args"], {}, { maxChunkBytes: 2 }, { fs, signal: controller.signal }), error => error === reason);
  assert.equal(released, 1);
});
