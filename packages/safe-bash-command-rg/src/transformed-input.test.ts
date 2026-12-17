import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { collectBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createRgCommand, type RgCommandsOptions } from "./index.js";

async function search(args: string[], invoke?: CommandContext["invoke"], options: RgCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const path of ["/file.gz", "/file.txt", "/skip.gz"]) await writeFuseFile(fs, path, new TextEncoder().encode("original\n"));
  let stdout = "", stderr = "";
  try {
    const result = await createRgCommand(options).execute({ command: "rg", args, cwd: "/", env: {}, fs,
      stdin: toByteSource("original\n"), signal: new AbortController().signal,
      ...(invoke ? { invoke } : {}),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

test("rg preprocesses selected virtual files with literal arguments and bounded stdin", async () => {
  const calls: string[] = [];
  const result = await search(["--pre=convert;literal", "--pre-glob=*.gz", "--pre-glob=!skip.gz", "--sort=path", "-n", "original|converted", "/"], async (command, args, options) => {
    calls.push(command);
    assert.deepEqual(args, ["/file.gz"]);
    assert.equal(new TextDecoder().decode(await collectBytes(options!.stdin!, { maxBytes: 64 })), "original\n");
    assert.equal(options!.stdinIsDefault, false);
    assert.ok(options!.signal);
    await options!.stdout!.write(Buffer.from("\ufeffconverted\n", "utf16le"));
    return { exitCode: 0 };
  });
  assert.deepEqual(calls, ["convert;literal"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "/file.gz:1:converted\n/file.txt:1:original\n/skip.gz:1:original\n", stderr: "" });
});

test("rg compressed search invokes a registered decoder and leaves other input alone", async () => {
  const calls: string[] = [];
  const result = await search(["-z", "original|decoded", "/file.gz", "/file.txt", "-"], async (command, args, options) => {
    calls.push(command);
    assert.deepEqual(args, ["-d", "-c"]);
    assert.equal(new TextDecoder().decode(await collectBytes(options!.stdin!, { maxBytes: 64 })), "original\n");
    await options!.stdout!.write(new TextEncoder().encode("decoded\n"));
    return { exitCode: 0 };
  });
  assert.deepEqual(calls, ["gzip"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "/file.gz:decoded\n/file.txt:original\n<stdin>:original\n", stderr: "" });
});

test("rg pre overrides decompression, while reset flags and stdin skip preprocessing", async () => {
  const calls: string[] = [];
  const invoke: CommandContext["invoke"] = async (command, _args, options) => {
    calls.push(command);
    await options!.stdout!.write(new TextEncoder().encode("converted\n"));
    return { exitCode: 0 };
  };
  assert.equal((await search(["--search-zip", "--pre=convert", "converted", "/file.gz"], invoke)).stdout, "converted\n");
  assert.deepEqual(calls, ["convert"]);
  for (const args of [["--pre=convert", "original", "-"], ["-z", "--no-search-zip", "--pre=convert", "--no-pre", "original", "/file.gz"]]) {
    assert.deepEqual(await search(args, invoke), { exitCode: 0, stdout: "original\n", stderr: "" });
  }
  assert.deepEqual(calls, ["convert"]);
});

test("rg reports unavailable or failed transforms and bounds their output", async () => {
  const unavailable = await search(["--pre=convert", "x", "/file.txt"]);
  assert.equal(unavailable.exitCode, 2);
  assert.match(unavailable.stderr, /invocation/);
  const failed = await search(["--pre=convert", "x", "/file.txt"], async () => ({ exitCode: 7 }));
  assert.equal(failed.exitCode, 2);
  assert.match(failed.stderr, /7/);
  const overflow = await search(["--pre=convert", "x", "/file.txt"], async (_command, _args, options) => {
    await options!.stdout!.write(new Uint8Array(9));
    return { exitCode: 0 };
  }, { maxFileBytes: 8 });
  assert.equal(overflow.exitCode, 2);
  assert.match(overflow.stderr, /byte limit/);
});
