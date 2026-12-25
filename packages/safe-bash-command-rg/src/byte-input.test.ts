import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

const cases: readonly [string[], Uint8Array, Uint8Array, number][] = [
  // Recorded ripgrep CRLF output: preserve existing endings and synthesize CRLF at EOF.
  [["--crlf", "-n", "hit"], Buffer.from("hit"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "-n", "hit"], Buffer.from("hit\r"), Buffer.from("1:hit\r\r\n"), 0],
  [["--crlf", "-n", "hit"], Buffer.from("hit\n"), Buffer.from("1:hit\n"), 0],
  [["--crlf", "-n", "hit"], Buffer.from("hit\r\n"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "-no", "hit"], Buffer.from("hit"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "-no", "hit"], Buffer.from("hit\r"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "-no", "hit"], Buffer.from("hit\n"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "-no", "hit"], Buffer.from("hit\r\n"), Buffer.from("1:hit\r\n"), 0],
  [["-n", "hit"], Buffer.from("hit"), Buffer.from("1:hit\n"), 0],
  [["-n", "hit"], Buffer.from("hit\r"), Buffer.from("1:hit\r\n"), 0],
  [["--crlf", "--null-data", "-n", "hit"], Buffer.from("hit"), Buffer.from("1:hit\0"), 0],
  [["--crlf", "-nA1", "hit"], Buffer.from("hit\ncontext\r"), Buffer.from("1:hit\n2-context\r\r\n"), 0],
  [["--crlf", "-Un", "hit\\nend"], Buffer.from("hit\nend"), Buffer.from("1:hit\n2:end\r\n"), 0],
  [["-M", "20", "--max-columns-preview", "x"], Buffer.from("a".repeat(48) + "x\n"), Buffer.from("a".repeat(20) + " [... omitted end of long line]\n"), 0],
  [["-M", "20", "--max-columns-preview", "-n", "a"], Buffer.from("a".repeat(48) + "x\n"), Buffer.from("1:" + "a".repeat(20) + " [... omitted end of long line]\n"), 0],
  [["-M3", "--max-columns-preview", "-C1", "a"], Buffer.from("zzzz\naaaa\nyyyy\n"), Buffer.from("zzz [... omitted end of long line]\naaa [... omitted end of long line]\nyyy [... omitted end of long line]\n"), 0],
  [["-M3", "--max-columns-preview", "é"], Buffer.from("éé\n"), Buffer.from("éé [... omitted end of long line]\n"), 0],
  [["--max-columns-preview", "a"], Buffer.from("aaaa\n"), Buffer.from("aaaa\n"), 0],
  [["-M3", "--max-columns-preview", "--no-max-columns-preview", "a"], Buffer.from("aaaa\n"), Buffer.from("[Omitted long matching line]\n"), 0],
  [["-n", "-m", "18", "-M", "3", "a"], Buffer.from("aaaaaa\naaa\n"), Buffer.from("1:[Omitted long matching line]\n2:[Omitted long matching line]\n"), 0],
  [["--max-columns=3", "-C1", "a"], Buffer.from("zzzz\naaaa\nyyyy\n"), Buffer.from("[Omitted long context line]\n[Omitted long matching line]\n[Omitted long context line]\n"), 0],
  [["-nM3", "é"], Buffer.from("éé\n"), Buffer.from("1:[Omitted long matching line]\n"), 0],
  [["--max-columns", "0", "a"], Buffer.from("aaaaaa\n"), Buffer.from("aaaaaa\n"), 0],
  [["-M3", "-o", "a"], Buffer.from("aaaa\n"), Buffer.from("a\na\na\na\n"), 0],
  [["-M3", "a"], Buffer.from("aaa"), Buffer.from("aaa\n"), 0],
  [["-M3", "-o", "a+"], Buffer.from("aaa\n"), Buffer.from("aaa\n"), 0],
  [["-M3", "-o", "a+"], Buffer.from("aaaa\n"), Buffer.from("[Omitted long matching line]\n"), 0],
  [["-M3", "--crlf", "a"], Buffer.from("aa\r\n"), Buffer.from("[Omitted long matching line]\r\n"), 0],
  [["-M3", "-v", "x"], Buffer.from("aaaa\n"), Buffer.from("[Omitted long matching line]\n"), 0],
  [["-M3", "--trim", "a"], Buffer.from("  aa\n"), Buffer.from("aa\n"), 0],
  [["-M3", "-r", "x", "a"], Buffer.from("aaaa\n"), Buffer.from("[Omitted long line with 4 matches]\n"), 0],
  [["-M3", "-r", "x", "a+"], Buffer.from("aaaa\n"), Buffer.from("x\n"), 0],
  [["-M3", "-c", "a"], Buffer.from("aaaa\n"), Buffer.from("1\n"), 0],
  [["-M3", "a"], Buffer.from("xxxx\n"), Buffer.from(""), 1],
  [["✓|FAIL"], Buffer.from("check ✓\n"), Buffer.from("check ✓\n"), 0],
  [["✓|FAIL"], Buffer.from("FAIL\n"), Buffer.from("FAIL\n"), 0],
  [["✓|FAIL"], Buffer.from("pass\n"), Buffer.from(""), 1],
  [["-o", "🦀+|FAIL"], Buffer.from("check 🦀🦀\n"), Buffer.from("🦀🦀\n"), 0],
  [["-ni", "commander"], Buffer.from("commander 🦀\n"), Buffer.from("1:commander 🦀\n"), 0],
  [["-ni", "detach|consume|encodepng"], Buffer.from("Consume 🦀\n"), Buffer.from("1:Consume 🦀\n"), 0],
  [["x"], Uint8Array.of(255), Buffer.from(""), 1],
  [["x"], Buffer.from([255, 120, 10]), Buffer.from([255, 120, 10]), 0],
  [["x+"], Buffer.from([255, 120, 120, 10]), Buffer.from([255, 120, 120, 10]), 0],
  [["-F", "é"], Buffer.from([255, 195, 169, 10]), Buffer.from([255, 195, 169, 10]), 0],
  [["-i", "x"], Buffer.from([255, 88, 10]), Buffer.from([255, 88, 10]), 0],
  [["-o", "x+"], Buffer.from([255, 120, 120, 10]), Buffer.from("xx\n"), 0],
  [["-o", "."], Buffer.from([255, 195, 169, 10]), Buffer.from("é\n"), 0],
  [["-o", "[^x]"], Buffer.from([255, 195, 169, 10]), Buffer.from("é\n"), 0],
  [["-x", "x"], Buffer.from([255, 120, 10]), Buffer.from(""), 1],
  [["--count-matches", ""], Buffer.from("é🦊"), Buffer.from("6\n"), 0],
  [["--count-matches", ""], Buffer.from("é🦊\n"), Buffer.from("7\n"), 0],
  [["--count-matches", "-F", ""], Buffer.from("é🦊"), Buffer.from("6\n"), 0],
  [["--count-matches", ""], Buffer.from("abc"), Buffer.from("3\n"), 0],
  [["--count-matches", ""], Buffer.from("abc\n"), Buffer.from("4\n"), 0],
  [["--count-matches", ""], Buffer.from(""), Buffer.from(""), 1],
  [["--count-matches", "$"], Buffer.from("é🦊"), Buffer.from("1\n"), 0],
];

for (const [args, input, expected, exitCode] of cases) test(`rg searches arbitrary stdin bytes: ${JSON.stringify(args)} ${Buffer.from(input).toString("hex")}`, async () => {
  const values = createCommandArguments([...args, "-"]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createRgCommand().execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.equal(result.exitCode, exitCode);
  assert.deepEqual(Buffer.concat(stdout), expected);
});

test("recursive rg continues past non-UTF-8 and NUL-containing files", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  await writeFuseFile(fs, "/files/a", Uint8Array.of(255));
  await writeFuseFile(fs, "/files/b", Uint8Array.of(255, 120, 10));
  await writeFuseFile(fs, "/files/c", Uint8Array.of(0, 120, 10));
  await writeFuseFile(fs, "/files/d", Buffer.from("x\n"));
  for (const pattern of ["x", "x+"]) {
    const values = createCommandArguments(["--sort", "path", "-l", pattern, "/files"]);
    let stdout = "", stderr = "";
    const result = await createRgCommand().execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: fs,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, "/files/b\n/files/d\n");
  }
});
