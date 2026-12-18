import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, type ShellValue } from "safe-bash-contracts";
import { createCommCommand, type CommLimits } from "./index.js";

const help = `Usage: comm [OPTION]... FILE1 FILE2
Compare sorted files using the selected collation.

Common supported options (additional behavior is documented in the package):
  -1
  -2
  -3
  --output-delimiter=STR
  --check-order
  --nocheck-order
  --total
  -z, --zero-terminated
  --help     display this help and exit
  --version  display implementation information and exit

This is the safe-bash virtual implementation; filesystem operations require backend capabilities.
`;
const version = "comm (safe-bash virtual implementation)\n";
const conflict = "comm: multiple output delimiters specified\n";

async function run(args: readonly ShellValue[], limits: Partial<CommLimits> = {}, env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "", stdinReads = 0, fsReads = 0;
  const result = await createCommCommand({ limits }).execute({
    command: "comm", args: values.args, argumentValues: values, cwd: "/", env,
    fs: new Proxy(createMemoryFuseFileSystem(), { get() { fsReads++; assert.fail("must not access files"); } }),
    stdin: (async function* () { stdinReads++; yield assert.fail("must not read stdin"); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(stdinReads, 0);
  assert.equal(fsReads, 0);
  return { ...result, stdout, stderr };
}

// Recorded GNU coreutils 9.4 option-order results; information retains Safe Bash branding.
for (const [args, exitCode, stdout, stderr] of [
  [["--out=:", "--out=|", "--help"], 1, "", conflict],
  [["--out", ":", "--out", "|", "--help"], 1, "", conflict],
  [["--output-delimiter=:", "--output-delimiter=|", "--version"], 1, "", conflict],
  [["--output-delimiter", ":", "--output-delimiter", "|", "--version"], 1, "", conflict],
  [["--out=:", "--output-delimiter", "|", "--he"], 1, "", conflict],
  [["--out", ":", "--output-delimiter=|", "--ver"], 1, "", conflict],
  [["--out=:", "--out=:", "--help"], 0, help, ""],
  [["--out", ":", "--output-delimiter=:", "--version"], 0, version, ""],
  [["--out=", "--out", "", "--help"], 0, help, ""],
  [["--out", "--help", "--out=--help", "--version"], 0, version, ""],
  [["--help", "--out=:", "--out=|"], 0, help, ""],
  [["--out=:", "--version", "--out=|"], 0, version, ""],
  [["--out=:", "--out=|", "--", "--help"], 1, "", conflict],
  [["--", "--out=:", "--out=|", "--help"], 1, "", "comm: extra operand '--help'\nTry 'comm --help' for more information.\n"],
  [["--", "--help"], 1, "", "comm: missing operand after '--help'\nTry 'comm --help' for more information.\n"],
  [["--help", "--", "--out=:", "--out=|"], 0, help, ""],
  [["missing", "--out=:", "--out=|", "--help"], 1, "", conflict],
] as const) {
  test(`comm information order: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args), { exitCode, stdout, stderr });
  });
}

for (const attached of [false, true]) {
  for (const second of [Uint8Array.of(0xfe), Uint8Array.of(0xff), new TextEncoder().encode("�")]) {
    test(`comm compares raw delimiter bytes before help: attached=${attached}, second=${[...second]}`, async () => {
      const delimiter = (bytes: Uint8Array) => attached
        ? [shellValueFromBytes(Uint8Array.of(...new TextEncoder().encode("--out="), ...bytes))]
        : ["--output-delimiter", shellValueFromBytes(bytes)];
      const same = second.length === 1 && second[0] === 0xfe;
      assert.deepEqual(await run([...delimiter(Uint8Array.of(0xfe)), ...delimiter(second), "--help"]), {
        exitCode: same ? 0 : 1, stdout: same ? help : "", stderr: same ? "" : conflict,
      });
    });
  }
}

test("comm retains argument and output limits during delimiter information scanning", async () => {
  const args = ["--out=:", "--out=:", "--help"];
  const maxArgumentBytes = args.join("").length;
  const maxOutputBytes = new TextEncoder().encode(help).length;
  assert.deepEqual(await run(args, { maxArgumentBytes, maxOutputBytes }), { exitCode: 0, stdout: help, stderr: "" });
  for (const [limits, label] of [
    [{ maxArgumentBytes: maxArgumentBytes - 1 }, "argument"],
    [{ maxOutputBytes: maxOutputBytes - 1 }, "output"],
  ] as const) {
    assert.deepEqual(await run(args, limits), {
      exitCode: 1, stdout: "", stderr: `comm: EFBIG: table-text ${label} limit exceeded\n`,
    });
  }
});

test("comm stops delimiter validation at the first POSIX operand", async () => {
  assert.deepEqual(await run(["left", "--out=:", "--out=|", "--help"], {}, { POSIXLY_CORRECT: "" }), {
    exitCode: 1, stdout: "", stderr: "comm: extra operand '--out=|'\nTry 'comm --help' for more information.\n",
  });
});
