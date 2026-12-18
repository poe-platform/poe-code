import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal } from "./index.js";

const epoch = "1790424000";
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

for (const [args, expected] of [
  [["-1", "2026"], ["September"]],
  [["--one", "2026"], ["September"]],
  [["-h1", "2026"], ["September"]],
  [["-n", "2", "2026"], ["September", "October"]],
  [["--months=2", "2026"], ["September", "October"]],
  [["-n2", "2026"], ["September", "October"]],
  [["2026"], months],
  [["--month=4", "-n", "2", "2026"], ["April", "May"]],
] as const) {
  test(`cal ${args.join(" ")} selects the requested months with a year operand`, async () => {
    let stdout = "", stderr = "";
    const result = await createCalCommand().execute({
      command: "cal", args: createCommandArguments(args).args, cwd: "/",
      env: { SOURCE_DATE_EPOCH: epoch, LC_ALL: "C", TZ: "UTC" },
      fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.deepEqual(months.filter(month => stdout.includes(month)), expected);
    assert.equal(evalSyncCal("cal", args, epoch) + "\n", stdout);
  });
}

for (const [command, args, exitCode, expected] of [
  ["cal", ["-n", "2", "2026"], 0, ["September", "October"]],
  ["cal", ["2026"], 1, []],
  ["ncal", ["-m", "4", "-n", "2", "2026"], 0, ["April", "May"]],
  ["cal", ["--month=12", "-n", "2", "9999"], 1, []],
] as const) {
  test(`${command} ${args.join(" ")} admits the requested count and year range`, async () => {
    let stdout = "", stderr = "";
    const result = await createCalCommand({ limits: { maxMonths: 2 } }).execute({
      command, args: createCommandArguments(args).args, cwd: "/",
      env: { SOURCE_DATE_EPOCH: epoch, LC_ALL: "C", TZ: "UTC" },
      fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, exitCode);
    assert.deepEqual(months.filter(month => stdout.includes(month)), expected);
    if (exitCode === 0) {
      assert.equal(stderr, "");
      assert.equal(evalSyncCal(command, args, epoch) + "\n", stdout);
    } else {
      assert.equal(stdout, "");
      assert.notEqual(stderr, "");
    }
  });
}
