import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createPrintfCommand, type PrintfLimits } from "./index.js";

async function run(format: string, limits?: Partial<PrintfLimits>) {
  let stdout = "", stderr = "";
  const result = await createPrintfCommand(limits === undefined ? {} : { limits }).execute({
    command: "printf", args: [format, "1"], cwd: "/", env: {},
    fs: {} as CommandContext["fs"], stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("omitted printf quotas allow fields beyond the former defaults", async () => {
  for (const [format, expected] of [
    ["%1000001s", " ".repeat(1_000_000) + "1"],
    ["%1000001d", " ".repeat(1_000_000) + "1"],
    ["%.1001d", "0".repeat(1000) + "1"],
    ["%.101f", "1." + "0".repeat(101)],
    ["%(%1000001Y)T", "0".repeat(999_997) + "1970"],
    [`%(${"x".repeat(1_000_001)})T`, "x".repeat(1_000_001)],
  ]) {
    const result = await run(format!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, expected!.length);
    assert.ok(result.stdout === expected);
  }
});

test("printf accepts unbounded and larger caller limits, and enforces finite time widths", async () => {
  assert.equal((await run("%.1001d", { maxPrecision: 1001 })).exitCode, 0);
  assert.equal((await run("%s", { maxWidth: Infinity, maxPrecision: Infinity })).stdout, "1");
  assert.equal((await run("%(%Y)T", { maxWidth: 0 })).stdout, "1970");
  assert.equal((await run("%(%1Y)T", { maxWidth: 0 })).exitCode, 1);
  const result = await run("%(%9Y)T", { maxWidth: 8 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /format width/);
});
