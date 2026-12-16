import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createNumfmtCommand, type NumfmtLimits } from "./index.js";

async function run(args: string[], env: Record<string, string>, stdin = "", limits: Partial<NumfmtLimits> = {}) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const result = await createNumfmtCommand({ limits }).execute({
    command: "numfmt", args, env, cwd: "/", fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(stdin), signal: new AbortController().signal,
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}

// Decimal/grouping output agrees with GNU numfmt and glibc UTF-8 locales.
// Grouped input follows coreutils 603ae275ce1e7c3fa017ed8d432647434344f402,
// simple_strtod_int: separators are allowed only between integral digits.
const cases = [
  { locale: "de_DE.UTF-8", args: ["--from=si", "1,5K"], stdout: "1500\n" },
  { locale: "de_DE.UTF-8", args: ["--to=si", "1500"], stdout: "1,5k\n" },
  { locale: "de_DE.UTF-8", args: ["--format=%.2f", "1,5"], stdout: "1,50\n" },
  { locale: "de_DE.UTF-8", args: ["--grouping", "1234567,5"], stdout: "1.234.567,5\n" },
  { locale: "de_DE.UTF-8", args: ["--format=%'f", "1234,5"], stdout: "1.234,5\n" },
  { locale: "de_DE.UTF-8", args: ["--format=%012.2f", "1.234,5"], stdout: "000001234,50\n" },
  { locale: "de_DE.UTF-8", args: ["--", "-,125"], stdout: "-0,125\n" },
  { locale: "en_US.UTF-8", args: ["1,234", "1,23"], stdout: "1234\n123\n" },
  { locale: "en_IN.UTF-8", args: ["--grouping", "123456789"], stdout: "12,34,56,789\n" },
  { locale: "fr_FR.UTF-8", args: ["--grouping", "1234567,50"], stdout: "1\u202f234\u202f567,50\n" },
  { locale: "fr_FR.UTF-8", args: ["--from=si", "1\u202f234,5K"], stdout: "1234500\n" },
  { locale: "en_US.UTF-8", args: ["--grouping", "9007199254740993"], stdout: "9,007,199,254,740,993\n" },
  { locale: "C", args: ["--to=si", "1500"], stdout: "1.5k\n" },
  { locale: "C.UTF-8", args: ["--grouping", "1234567.5"], stdout: "1234567.5\n" },
];
for (const entry of cases) test(`numfmt locale ${entry.locale}: ${entry.args.join(" ")}`, async () => {
  assert.deepEqual(await run(entry.args, { LC_NUMERIC: entry.locale, LC_MESSAGES: "C" }),
    { exitCode: 0, stdout: entry.stdout, stderr: "" });
});

test("locale precedence and numeric locale validation are independent of messages", async () => {
  for (const env of [
    { LANG: "de_DE.UTF-8" },
    { LANG: "C", LC_NUMERIC: "de_DE.UTF-8" },
    { LANG: "C", LC_NUMERIC: "C", LC_ALL: "de_DE.UTF-8" },
    { LANG: "de_DE.UTF-8", LC_NUMERIC: "", LC_ALL: "" },
  ]) assert.deepEqual(await run(["--debug", "--to=si", "1500"], env),
    { exitCode: 0, stdout: "1,5k\n", stderr: "" });
  assert.deepEqual(await run(["--to=si", "1500"], { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" }),
    { exitCode: 0, stdout: "1.5k\n", stderr: "" });
  assert.deepEqual(await run(["--debug", "--to=si", "1500"], { LC_NUMERIC: "invalid_locale", LC_MESSAGES: "C" }),
    { exitCode: 0, stdout: "1.5k\n", stderr: "numfmt: failed to set locale\n" });
});

test("localized stdin preserves fields, suffixes, precision and invalid-mode status", async () => {
  assert.deepEqual(await run(["--field=2", "--delimiter=;", "--from=si", "--suffix=B"],
    { LC_NUMERIC: "de_DE.UTF-8" }, "size;1,5KB\n"),
    { exitCode: 0, stdout: "size;1500B\n", stderr: "" });
  for (const value of ["1,,234", "1,234,", "1.2,3"]) {
    assert.deepEqual(await run(["--invalid=fail", value, "2.5"], { LC_NUMERIC: "en_US.UTF-8" }),
      { exitCode: 2, stdout: `${value}\n2.5\n`, stderr: `numfmt: invalid suffix in input: '${value}'\n` });
  }
});

test("localized scanning and output retain explicit budgets", async () => {
  const result = await run(["--", "0,".repeat(1000) + "1"], { LC_NUMERIC: "en_US.UTF-8" }, "", { maxWork: 20 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /work limit exceeded/);
  assert.deepEqual(await run(["--grouping", "1234"], { LC_NUMERIC: "fr_FR.UTF-8" }, "", { maxOutputBytes: 8 }),
    { exitCode: 0, stdout: "1\u202f234\n", stderr: "" });
  assert.equal((await run(["--grouping", "1234"], { LC_NUMERIC: "fr_FR.UTF-8" }, "", { maxOutputBytes: 7 })).exitCode, 1);
});
