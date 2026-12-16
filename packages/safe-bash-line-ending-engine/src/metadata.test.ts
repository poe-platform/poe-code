import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import metadata from "../package.json" with { type: "json" };
import { createLineEndingExecutor } from "./command.js";
import type { Direction, LineEndingCommandsOptions } from "./internal.js";

async function run(command: Direction, args: string[], options: LineEndingCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let reads = 0;
  try {
    await writeFuseFile(fs, "/input", Buffer.from("hello\r\n"));
    const result = await createLineEndingExecutor(command, options)({
      command, args, fs, cwd: "/", env: { LANG: "nl_NL.UTF-8" }, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("stdin\r\n"); } },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), reads,
      file: Buffer.from(await readFuseFile(fs, "/input")).toString() };
  } finally { await fs.destroy(); }
}

// The upstream manual specifies successful, terminating version/license options.
// Implementation identity, license, and supported capabilities belong to Safe Bash.
for (const command of ["dos2unix", "unix2dos"] as const) {
  for (const flag of ["-V", "--version", "-L", "--license"]) {
    test(`${command} ${flag} prints metadata without reading stdin or later operands`, async () => {
      const result = await run(command, ["-q", flag, "input", "--invalid"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.reads, 0);
      assert.equal(result.file, "hello\r\n");
      if (flag === "-V" || flag === "--version") {
        assert.ok(result.stdout.startsWith(`${command} (Safe Bash) ${metadata.version}\n`));
        assert.ok(result.stdout.includes("UTF-16"));
        assert.ok(result.stdout.includes("English"));
      } else {
        assert.ok(result.stdout.includes("MIT License\n"));
        assert.ok(result.stdout.includes("Copyright (c) 2026 Poe Platform"));
        assert.ok(result.stdout.includes("ISO conversion tables from dos2unix 7.5.2"));
        assert.ok(result.stdout.includes("Redistribution and use in source and binary forms"));
      }
    });
  }
  test(`${command} metadata obeys the output byte limit`, async () => {
    const result = await run(command, ["--license", "input"], { limits: { maxOutputBytes: 1 } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("output bytes"));
    assert.equal(result.reads, 0);
    assert.equal(result.file, "hello\r\n");
  });
  test(`${command} help describes metadata flags and the virtual profile`, async () => {
    const result = await run(command, ["--help", "input"]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.reads, 0);
    assert.equal(result.file, "hello\r\n");
    for (const option of ["--version", "--license", "--error-binary", "--no-error-binary", "--follow-symlink"]) {
      assert.ok(result.stdout.includes(option), option);
    }
  });
  test(`${command} still converts stdin without metadata flags`, async () => {
    const result = await run(command, []);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, command === "dos2unix" ? "stdin\n" : "stdin\r\n");
    assert.equal(result.reads, 1);
  });
}
