import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

async function run(args: string[]) {
  let stdout = "", stderr = "";
  let reads = 0;
  const fs = createMemoryFuseFileSystem();
  fs.lookup = async () => { reads++; throw new Error("unexpected filesystem access"); };
  const result = await createOdCommand({ maxInputBytes: 0 }).execute({
    command: "od", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: (async function* () { reads++; yield new TextEncoder().encode("input"); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(reads, 0, "information and usage errors must not read input");
  return { ...result, stdout, stderr };
}

// Package contract: information options exit successfully without reading input.
for (const info of ["--help", "--version"]) {
  test(`od accepts ${info} after supported options`, async () => {
    const expected = await run([info]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    if (info === "--help") assert.ok(expected.stdout.startsWith("Usage: od [OPTION]... [FILE]...\n"));
    else assert.equal(expected.stdout, "od (safe-bash virtual implementation)\n");
    for (const prefix of [
      ...[..."cabBdDefFhiIlLoOsxX"].map(flag => [`-${flag}`]),
      ["-cv"], ["-S", "3"], ["-S3"], ["--strings"], ["--strings=3"],
      ["-w"], ["-w8"], ["--width"], ["--width=8"],
      ["-A", "x"], ["-j0"], ["-N", "1"], ["-tx1"],
      ["--endian", "big"], ["--traditional"], ["--output-duplicates"],
      ["--str"], ["--wid"], ["--form", "x1"], ["/missing"],
    ]) {
      assert.deepEqual(await run([...prefix, info, "/missing"]), expected, prefix.join(" "));
    }
  });
}

test("od keeps option arguments and errors ahead of information options", async () => {
  for (const args of [
    ["-q", "--help"], ["-cq", "--version"], ["--unknown", "--help"],
    ["--output-duplicates=yes", "--help"], ["--t", "--help"],
    ["-t", "--help"], ["--format", "--version"], ["-S", "--help"],
    ["-w--help"], ["--width=--help"],
  ]) {
    const result = await run(args);
    assert.equal(result.exitCode, 2, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  assert.deepEqual(await run(["--version", "--help", "-q"]), await run(["--version"]));
});
