import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFactorCommand, type FactorCommandsOptions } from "./index.js";

async function run(args: string[], env: CommandContext["env"] = {}, options: FactorCommandsOptions = {}, input?: Uint8Array) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const decoder = new TextDecoder();
  const result = await createFactorCommand(options).execute({
    command: "factor", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: input ? toByteSource(input) : { [Symbol.asyncIterator]() { assert.fail("unexpected stdin access"); } },
    stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("factor help describes both exponent spellings and the GNU reference", async () => {
  const result = await run(["--help", "--invalid"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("Usage: factor [OPTION] [NUMBER]...\n"));
  assert.ok(result.stdout.includes("  -h, --exponents   print repeated factors in form p^e unless e is 1\n"));
  assert.ok(result.stdout.includes("      --help        display this help and exit\n"));
  assert.ok(result.stdout.includes("      --version     output version information and exit\n"));
  assert.ok(result.stdout.includes("https://www.gnu.org/software/coreutils/factor"));
  assert.ok(!result.stdout.includes("Maximum supported value: Infinity"));
  assert.deepEqual(await run(["-h", "12"]), { exitCode: 0, stdout: "12: 2^2 3\n", stderr: "" });
});

test("factor version identifies the implementation, license and compatibility reference", async () => {
  assert.deepEqual(await run(["--version", "--invalid"]), {
    exitCode: 0,
    stdout: "factor (safe-bash virtual implementation)\nGNU coreutils 9.7 command-line reference.\nCopyright (c) 2026 Poe Platform\nLicense MIT. This software is provided without warranty.\n",
    stderr: "",
  });
});

test("factor information respects output limits and earlier invalid options", async () => {
  assert.deepEqual(await run(["--help"], {}, { limits: { maxOutputBytes: 16 } }), {
    exitCode: 1, stdout: "", stderr: "factor: output bytes limit exceeded\n",
  });
  assert.deepEqual(await run(["--bad", "--help"]), {
    exitCode: 1, stdout: "", stderr: "factor: unrecognized option '--bad'\nTry 'factor --help' for more information.\n",
  });
});

// GNU factor 9.7 uses two 64-bit words with the top bit clear before GMP.
// Algorithm-specific GNU traces are outside the portable command's contract.
test("factor debug distinguishes the GNU single/arbitrary precision boundary", async () => {
  const below = "170141183460469231731687303715884105727";
  const at = "170141183460469231731687303715884105728";
  assert.deepEqual(await run(["---debug", "-h", "0", "18446744073709551616", below, at]), {
    exitCode: 0,
    stdout: `0:\n18446744073709551616: 2^64\n${below}: ${below}\n${at}: 2^127\n`,
    stderr: "[using single-precision arithmetic] ".repeat(3) + "[using arbitrary-precision arithmetic] ",
  });
});

// Recorded GNU coreutils 9.4 output; the locale quoting contract also applies to 9.7.
for (const [env, utf8] of [
  [{}, false],
  [{ LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANG: "en_US.utf8" }, false],
  [{ LC_ALL: "POSIX" }, false],
  [{ LC_ALL: "C.UTF-8", LC_CTYPE: "C" }, true],
  [{ LC_ALL: "", LC_CTYPE: "C.UTF-8", LC_MESSAGES: "C" }, true],
  [{ LANG: "en_US.utf8" }, true],
] as const) test(`factor diagnostic quoting: ${JSON.stringify(env)}`, async () => {
  const input = ["é", "a'b", "a\\b", "a’b", "a\nb", "a\u0085b", "a\u200bb"];
  const quoted = utf8
    ? ["‘é’", "‘a'b’", "‘a\\\\b’", "‘a\\’b’", "‘a\\nb’", "‘a\\302\\205b’", "‘a\u200bb’"]
    : ["'\\303\\251'", "'a\\'b'", "'a\\\\b'", "'a\\342\\200\\231b'", "'a\\nb'", "'a\\302\\205b'", "'a\\342\\200\\213b'"];
  assert.deepEqual(await run(["--", ...input, "12"], env), {
    exitCode: 1, stdout: "12: 2 2 3\n",
    stderr: quoted.map(value => `factor: ${value} is not a valid positive integer\n`).join(""),
  });
});

test("UTF-8 diagnostics preserve malformed bytes and count their encoded size", async () => {
  const env = { LC_ALL: "C.UTF-8" };
  assert.deepEqual(await run([], env, {}, Uint8Array.of(0xff, 0xc3, 0xa9, 0xc0, 0xaf, 0x20, 0x31, 0x32)), {
    exitCode: 1, stdout: "12: 2 2 3\n", stderr: "factor: ‘\\377é\\300\\257’ is not a valid positive integer\n",
  });
  const diagnostic = "factor: ‘é’ is not a valid positive integer\n";
  const size = new TextEncoder().encode(diagnostic).length;
  assert.deepEqual(await run(["é"], env, { limits: { maxDiagnosticBytes: size } }), {
    exitCode: 1, stdout: "", stderr: diagnostic,
  });
  assert.deepEqual(await run(["é"], env, { limits: { maxDiagnosticBytes: size - 1 } }), {
    exitCode: 1, stdout: "", stderr: "factor: diagnostic bytes limit exceeded\n",
  });
});
