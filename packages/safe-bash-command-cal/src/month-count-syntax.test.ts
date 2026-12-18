import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal, type CalCommandsOptions } from "./index.js";

async function run(args: readonly string[], options: CalCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createCalCommand(options).execute({
    command: "cal", args: createCommandArguments(args).args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

function forms(value: string): string[][] {
  return [["-n", value], ["--months", value], [`--months=${value}`], [`-n${value}`], ["-hn", value]];
}

// util-linux 2.40 parses a base-10 integer and requires the entire token.
for (const value of ["1e1", "0x2", "0b10", "0o2", "2.0", "2 ", "2\n", "2x", "+", "", "0", "-2", "9007199254740992"]) {
  test(`cal rejects malformed or out-of-range month count ${JSON.stringify(value)} before rendering`, async () => {
    for (const flags of forms(value)) {
      // Keep an empty attached value empty rather than consuming the next operand.
      const args = value === "" ? flags : [...flags, "9", "2026"];
      const result = await run(args, { clock() { assert.fail("invalid count must not reach rendering"); } });
      assert.equal(result.exitCode, 1, flags.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith("cal: invalid month count"));
      assert.equal(evalSyncCal("cal", args), undefined);
    }
  });
}

for (const value of ["2", "02", "+2", " \t\n\r\v\f2"]) {
  test(`cal accepts decimal month count ${JSON.stringify(value)} at maxMonths`, async () => {
    for (const flags of forms(value)) {
      const args = [...flags, "9", "2026"];
      const result = await run(args, { limits: { maxMonths: 2 } });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.includes("September 2026"));
      assert.ok(result.stdout.includes("October 2026"));
      assert.ok(!result.stdout.includes("November"));
      assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
    }
  });
}

test("cal rejects counts above maxMonths before rendering", async () => {
  for (const flags of forms("3")) {
    const result = await run([...flags, "9", "2026"], {
      limits: { maxMonths: 2 }, clock() { assert.fail("over-limit count must not reach rendering"); },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  }
  assert.equal(evalSyncCal("cal", ["-n", "25", "9", "2026"]), undefined);
  const maximum = await run(["-n", String(Number.MAX_SAFE_INTEGER), "9", "2026"]);
  assert.equal(maximum.exitCode, 1);
  assert.equal(maximum.stdout, "");
  assert.ok(maximum.stderr.includes("year range"));
});

test("cal handles long count tokens and preserves optional argument-byte limits", async () => {
  const invalid = await run(["-n", "1e" + "0".repeat(100_000)], {
    clock() { assert.fail("malformed count must not reach rendering"); },
  });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  const args = ["-n", "0".repeat(100_000) + "2", "9", "2026"];
  assert.equal((await run(args)).exitCode, 0);
  const limited = await run(args, { limits: { maxArgumentBytes: 32 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.equal(limited.stderr, "cal: argument list too long\n");
});
