import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createStringsCommand } from "./index.js";

test("strings retains GNU legacy operand ordering and the explicit-length alternative", async () => {
  // GNU strings 2.42, LC_ALL=C, POSIXLY_CORRECT unset: the trailing legacy
  // option fails with "invalid integer argument nput"; both alternatives
  // exit 0 with "four\neight888\n". No native executable is needed here.
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("abc\0four\0eight888\0");
  await writeFuseFile(fs, "/input", input);
  for (const [args, expected] of [
    [["input", "-4"], { exitCode: 1, stdout: "", stderr: "strings: invalid number 'nput'\n" }],
    [["-4", "input"], { exitCode: 0, stdout: "four\neight888\n", stderr: "" }],
    [["input", "-n", "4"], { exitCode: 0, stdout: "four\neight888\n", stderr: "" }],
  ] as const) {
    let stdout = "", stderr = "";
    const values = createCommandArguments(args);
    const result = await createStringsCommand().execute({
      command: "strings", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { assert.fail("file operands must not read stdin"); yield input; })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, expected);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  }
});

async function run(args: string[]) {
  let stdout = "", stderr = "", reads = 0;
  const values = createCommandArguments(args);
  const result = await createStringsCommand().execute({
    command: "strings", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      reads++;
      yield new TextEncoder().encode("seven77\0eight888\0ten0000000\0sixteen000000000\0");
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, reads };
}

// GNU binutils 2.44 strings.c set_string_min uses strtoul(..., 0) and
// accepts lengths from 1 through UINT_MAX - 1. These cases need no host binary.
for (const [specification, stdout] of [
  ["0x10", "sixteen000000000\n"],
  ["0X0a", "ten0000000\nsixteen000000000\n"],
  ["010", "eight888\nten0000000\nsixteen000000000\n"],
  ["10", "ten0000000\nsixteen000000000\n"],
  ["+010", "eight888\nten0000000\nsixteen000000000\n"],
  [" \t+0x10", "sixteen000000000\n"],
  ["1", "seven77\neight888\nten0000000\nsixteen000000000\n"],
  ["4294967294", ""],
  ["0xfffffffe", ""],
  ["037777777776", ""],
]) {
  test(`strings parses minimum length ${JSON.stringify(specification)} with base zero`, async () => {
    assert.deepEqual(await run(["-n", specification!]), { exitCode: 0, stdout, stderr: "", reads: 1 });
  });
}

for (const specification of ["0", "0x0", "4294967295", "4294967296", "0xffffffff", "0x100000000",
  "037777777777", "040000000000", "9007199254740992", "-1", "08", "0b10", "0o10", "0x", "1x", "1 ", "1\n", "", "+", "\u00a010"]) {
  test(`strings rejects invalid minimum length ${JSON.stringify(specification)} before reading input`, async () => {
    const result = await run(["-n", specification]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`invalid number '${specification}'`), result.stderr);
    assert.equal(result.reads, 0);
  });
}

test("strings long, attached and legacy length options retain filtering and validation", async () => {
  for (const args of [["--bytes=010"], ["--bytes", "010"], ["-n010"], ["-010"], ["-n", "16", "-n", "010"]]) {
    assert.deepEqual(await run(args), {
      exitCode: 0, stdout: "eight888\nten0000000\nsixteen000000000\n", stderr: "", reads: 1,
    });
  }
  for (const args of [["--bytes=4294967295"], ["-4294967295"], ["-n", "08", "-n", "8"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("invalid number"), result.stderr);
    assert.equal(result.reads, 0);
  }
});
