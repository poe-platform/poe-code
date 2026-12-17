import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createSedCommand, type SedCommandsOptions } from "./index.js";

async function run(args: string[], input = "", settings: SedCommandsOptions = {}, invoke?: CommandContext["invoke"], files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(text));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createSedCommand(settings).execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    ...(invoke ? { invoke } : {}),
  });
  return { ...result, stdout, stderr, fs };
}

// Recorded GNU sed 4.9 traces; tests never invoke a native reference tool.
for (const option of ["--help", "--version"]) test(`sed ${option} needs no program or input`, async () => {
  const result = await run([option]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, option === "--help" ? /Usage: sed/ : /sed .*Safe Bash/);
});

for (const option of ["-b", "--binary", "-bn"]) test(`sed ${option} preserves CR and NUL bytes`, async () => {
  const result = await run([option, "s/a/A/p"], "a\r\n\0a");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, option === "-bn" ? "A\r\n\0A" : "A\r\nA\r\n\0A\n\0A");
});

for (const script of ["2r /read", "1,2r /read", "R /read", "2w /out", "W /out", "e echo bad", "s/a/b/e", "s/a/b/w /out"]) test(`sandbox rejects ${script} before side effects`, async () => {
  const result = await run(["--sandbox", "-i.bak", script, "/input"], "", {}, async () => assert.fail("unexpected invocation"), { "/input": "a\n", "/out": "old" });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /e\/r\/w commands disabled in sandbox mode/);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/input")), "a\n");
  await assert.rejects(readFuseFile(result.fs, "/input.bak"));
});

test("sandbox permits script files and in-place edits", async () => {
  const result = await run(["--sandbox", "-f", "/script", "-i", "/input"], "", {}, undefined, { "/input": "a\n", "/script": "s/a/A/" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/input")), "A\n");
});

test("sandbox also checks cached programs", async () => {
  assert.equal((await run(["w /out"], "a\n")).exitCode, 0);
  const result = await run(["--sandbox", "w /out"], "a\n", {}, undefined, { "/out": "old" });
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/out")), "old");
});

for (const [script, input, expected] of [
  ["s/a/A/;h;x;2d", "a\nb\n", `SED PROGRAM:
  s/a/A/
  h
  x
  2 d
INPUT:   'STDIN' line 1
PATTERN: a
COMMAND: s/a/A/
MATCHED REGEX REGISTERS
  regex[0] = 0-1 'a'
PATTERN: A
COMMAND: h
HOLD:    A
COMMAND: x
PATTERN: A
HOLD:    A
COMMAND: 2 d
END-OF-CYCLE:
A
INPUT:   'STDIN' line 2
PATTERN: b
COMMAND: s/a/A/
PATTERN: b
COMMAND: h
HOLD:    b
COMMAND: x
PATTERN: b
HOLD:    b
COMMAND: 2 d
END-OF-CYCLE:
`],
  ["N;D", "a\nb\n", `SED PROGRAM:
  N
  D
INPUT:   'STDIN' line 1
PATTERN: a
COMMAND: N
PATTERN: a\\nb
COMMAND: D
PATTERN: b
COMMAND: N
END-OF-CYCLE:
b
`],
] as const) test(`debug trace: ${script}`, async () => {
  const result = await run(["--debug", script], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});

test("ordinary substitution remains unchanged", async () => {
  const result = await run(["s/a/A/;s/b/B/"], "ab\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "AB\n");
});

for (const [script, expected] of [
  ["s#a#b#;s#b#c#", `SED PROGRAM:
  s/a/b/
  s/b/c/
INPUT:   'STDIN' line 1
PATTERN: a
COMMAND: s/a/b/
MATCHED REGEX REGISTERS
  regex[0] = 0-1 'a'
PATTERN: b
COMMAND: s/b/c/
MATCHED REGEX REGISTERS
  regex[0] = 0-1 'b'
PATTERN: c
END-OF-CYCLE:
c
`],
  ["2{p}", `SED PROGRAM:
  2 {
    p
  }
INPUT:   'STDIN' line 1
PATTERN: a
COMMAND: 2 {
COMMAND: }
END-OF-CYCLE:
a
`],
  ["s/\\(a\\)/X/g", `SED PROGRAM:
  s/\\\\(a\\\\)/X/g
INPUT:   'STDIN' line 1
PATTERN: a
COMMAND: s/\\\\(a\\\\)/X/g
MATCHED REGEX REGISTERS
  regex[0] = 0-1 'a'
  regex[1] = 0-1 'a'
PATTERN: X
END-OF-CYCLE:
X
`],
] as const) test(`debug canonical program: ${script}`, async () => {
  const result = await run(["--debug", script], "a\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, expected);
});

test("debug output stays on stdout during in-place editing", async () => {
  const result = await run(["--debug", "-i", "s/a/A/", "/input"], "", {}, undefined, { "/input": "a\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("INPUT:   '/input' line 1\nPATTERN: a"));
  assert.ok(result.stdout.endsWith("PATTERN: A\nEND-OF-CYCLE:\n"));
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, "/input")), "A\n");
});

test("debug respects quiet and zero-delimited input", async () => {
  const result = await run(["--debug", "-nz", "N;p"], "a\0b\0");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "SED PROGRAM:\n  N\n  p\nINPUT:   'STDIN' line 1\nPATTERN: a\nCOMMAND: N\nPATTERN: a\\o000b\nCOMMAND: p\na\0b\0END-OF-CYCLE:\n");
});

for (const settings of [{ maxBufferBytes: 64 }, { maxSteps: 30 }]) test(`debug retains quotas ${JSON.stringify(settings)}`, async () => {
  const result = await run(["--debug", ":again;h;b again"], "\t".repeat(24) + "\n", settings);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /limit/);
});

test("option values and operands are not interpreted as informational options", async () => {
  const value = await run(["-e", "--help"], "a\n");
  assert.notEqual(value.exitCode, 0);
  assert.equal(value.stdout, "");
  const operand = await run(["p", "--", "--help"], "", {}, undefined, { "/--help": "a\n" });
  assert.equal(operand.exitCode, 0, operand.stderr);
  assert.equal(operand.stdout, "a\na\n");
});
