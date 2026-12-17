import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

// Recorded GNU coreutils 9.4 outputs for locale and C decimal operands,
// localized output, and grouping requested by the format.
const cases: { args: string[]; locale?: string; env?: Record<string, string>; output: string; error?: string; maxRecordBytes?: number }[] = [
  { args: ["-f", "%.1f", "1,5", "0,5", "2,5"], output: "1,5\n2,0\n2,5\n" },
  { args: ["1.5", "0.5", "2.5"], output: "1,5\n2,0\n2,5\n" },
  { args: ["-w", "9.5", "0.5", "10"], output: "09,5\n10,0\n" },
  { args: ["-f", "%.1f", "--", "-,5", ",5", ",5"], output: "-0,5\n0,0\n0,5\n" },
  { args: ["-f", "%'.1f", "1000.5", "1000.5"], output: "1.000,5\n" },
  { args: ["-f", "%'.1f", "1000", "0,1", "1000,3"], output: "1.000,0\n1.000,1\n1.000,2\n1.000,3\n" },
  { args: ["-f", "%.1f", "1000,5", "1000,5"], output: "1000,5\n" },
  { args: ["-f", "%'+012.1f", "1000,5", "1000,5"], output: "+00001.000,5\n" },
  { args: ["-f", "[%'#.0f]", "1000", "1000"], output: "[1.000,]\n" },
  { args: ["-f", "%.1e", "1500", "1000", "1500"], output: "1,5e+03\n" },
  { args: ["-f", "%.2g", "1,5", "1,5"], output: "1,5\n" },
  { args: ["-f", "%.1a", "0x1,1p0", "0x1,1p0"], output: "0x8,8p-3\n" },
  { args: ["-f", "%.1f", "-0,0", "0"], output: "-0,0\n" },
  { args: ["-f", "%'.1f", "1000.5", "1000.5"], locale: "en_US", output: "1,000.5\n" },
  { args: ["-f", "%'.1f", "1234567.5", "1234567.5"], locale: "en_IN.UTF-8", output: "12,34,567.5\n" },
  { args: ["-f", "%'.1f", "1234.5", "1234.5"], locale: "fr_FR.UTF-8", output: "1\u202f234,5\n" },
  { args: ["-f", "%'-12.1f", "1234.5", "1234.5"], locale: "fr_FR.UTF-8", output: "1\u202f234,5     \n" },
  { args: ["-f", "%'.1f", "1234.5", "1234.5"], locale: "fr_FR.UTF-8", output: "", maxRecordBytes: 8, error: "record limit exceeded" },
  { args: ["-f", "%'.1f", "1000.5", "1000.5"], locale: "invalid_locale", output: "1000.5\n" },
  { args: ["-f", "%.1f", "1,5", "1,5"], env: { LC_ALL: "", LC_NUMERIC: "de_DE.UTF-8", LANG: "C" }, output: "1,5\n" },
  { args: ["-f", "%.1f", "1,5", "1,5"], env: { LANG: "de_DE.UTF-8" }, output: "1,5\n" },
  { args: ["1.5", "1.5"], env: { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" }, output: "1.5\n" },
  { args: ["-f", "%.1f", "1,5", "1,5"], locale: "C", output: "", error: "invalid floating point argument: '1,5'" },
  { args: ["1.234,5", "1.234,5"], output: "", error: "invalid floating point argument: '1.234,5'" },
];

for (const { args, locale = "de_DE.UTF-8", env = { LC_ALL: locale }, output, error, maxRecordBytes = Infinity } of cases) {
  test(`seq numeric locale ${JSON.stringify({ args, env, maxRecordBytes })}`, async () => {
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createSeqCommand({ limits: { maxRecordBytes } }).execute({
      command: "seq", args: values.args, argumentValues: values, cwd: "/", env,
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    assert.equal(stdout, output);
    if (error) assert.ok(stderr.includes(error), stderr);
    else assert.equal(stderr, "");
  });
}
