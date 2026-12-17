import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createRgrepCommand } from "./index.js";

// Recorded GNU grep 3.11 behavior: C for NUL bytes, C.UTF-8 for invalid UTF-8.
for (const [name, flags, hex, locale, stdout, stderr, exitCode] of [
  ["NUL after match", [], "6100", "C", "", "rgrep: (standard input): binary file matches\n", 0],
  ["binary record after matching text", [], "610a00620a", "C", "", "rgrep: (standard input): binary file matches\n", 0],
  ["binary record before matching text", ["-E"], "00620a61310a", "C", "", "rgrep: (standard input): binary file matches\n", 0],
  ["invalid UTF-8", ["-E"], "ff61310a", "C.UTF-8", "", "rgrep: (standard input): binary file matches\n", 0],
  ["fixed binary match", ["-F"], "6100", "C", "", "rgrep: (standard input): binary file matches\n", 0],
  ["binary nonmatch", [], "6200", "C", "", "", 1],
  ["neighboring text", [], "610a", "C", "a\n", "", 0],
] as const) {
  test(`rgrep ${name}`, async () => {
    let out = "", err = "";
    const result = await createRgrepCommand().execute({
      command: "rgrep", args: [...flags, flags.some(flag => flag === "-E") ? "a[0-9]" : "a", "-"],
      cwd: "/", env: { LC_ALL: locale }, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(Buffer.from(hex, "hex")), stdinIsDefault: false,
      stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, { exitCode, stdout, stderr });
  });
}

test("rgrep reports binary matches and continues recursively without changing files", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/work/nested");
  const binary = Buffer.from("a\0");
  await writeFuseFile(fs, "/work/binary", binary);
  await writeFuseFile(fs, "/work/nested/text", Buffer.from("a\n"));
  let stdout = "", stderr = "";
  const result = await createRgrepCommand().execute({
    command: "rgrep", args: ["a", "."], cwd: "/work", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(""), stdinIsDefault: true,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
    exitCode: 0, stdout: "./nested/text:a\n", stderr: "rgrep: ./binary: binary file matches\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/work/binary"), new Uint8Array(binary));
});
