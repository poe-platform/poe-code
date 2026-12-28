import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal, type CalCommandsOptions } from "./index.js";

const epoch = String(Date.parse("2026-08-31T23:30:00Z") / 1000);
async function run(args: string[], command: "cal" | "ncal" = "cal", env: Record<string, string> = {}, options: CalCommandsOptions = {}) {
  env = { SOURCE_DATE_EPOCH: epoch, ...env };
  let stdout = "", stderr = "";
  const result = await createCalCommand(options).execute({
    command, args: createCommandArguments(args).args, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  if (!options.clock && !options.limits && !args.includes("--help") && !args.includes("--version")) {
    assert.equal(evalSyncCal(command, args, env.SOURCE_DATE_EPOCH, env), result.exitCode === 0 ? stdout.slice(0, -1) : undefined);
  }
  return { ...result, stdout, stderr };
}

// util-linux 2.40 cal(1), PARAMETERS: a single nonnumeric operand is a
// localized month name, timestamp, or relative date. Digits alone stay a year.
for (const [input, month, year] of [
  ["August", "8", "2026"], ["aug", "8", "2026"],
  ["2024-02-29", "2", "2024"], ["2024-02-29 23:00:00", "2", "2024"],
  ["2026-09-01T00:30:00+02:00", "8", "2026"], ["@0", "1", "1970"],
  ["now", "8", "2026"], ["today", "8", "2026"], ["yesterday", "8", "2026"],
  ["tomorrow", "9", "2026"], ["+2days", "9", "2026"], ["1 week ago", "8", "2026"],
  ["1 week left", "9", "2026"],
] as const) {
  test(`cal accepts the single operand ${input}`, async () => {
    const expected = await run([month, year]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run([input]), expected);
  });
}

test("single operands preserve numeric years, locales, time zones and the injected clock", async () => {
  assert.deepEqual(await run(["2026"]), await run(["-y", "2026"]));
  assert.deepEqual(await run(["8"]), await run(["-y", "8"]));
  assert.deepEqual(await run(["März"], "cal", { LANG: "de_DE.UTF-8" }), await run(["3", "2026"], "cal", { LANG: "de_DE.UTF-8" }));
  assert.deepEqual(await run(["August"], "ncal"), await run(["8", "2026"], "ncal"));
  const env = { TZ: "America/Los_Angeles" };
  assert.deepEqual(await run(["2026-09-01T00:30:00Z"], "cal", env), await run(["8", "2026"], "cal", env));
  assert.deepEqual(await run(["tomorrow"], "cal", {}, { clock: () => new Date("2026-12-31T12:00:00Z") }), await run(["1", "2027"]));
  assert.deepEqual(await run(["--", "-1 day"]), await run(["8", "2026"]));
});

// FreeBSD 14 ncal(1), -m: f/p selects the next/previous occurrence of
// that numeric month, including the next/previous year for the same month.
test("ncal month suffixes select the following or preceding occurrence", async () => {
  for (const [month, year] of [["7f", "2027"], ["8f", "2027"], ["9f", "2026"], ["7p", "2026"], ["8p", "2025"], ["9p", "2025"], ["8F", "2027"], ["8P", "2025"]] as const) {
    const expected = await run([month.slice(0, -1), year], "ncal");
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run(["-m", month], "ncal"), expected);
    assert.deepEqual(await run([`-hm${month}`], "ncal"), expected);
  }
  assert.deepEqual(await run(["-d", "2026-12", "-m", "1f"], "ncal"), await run(["1", "2027"], "ncal"));
  assert.deepEqual(await run(["-m", "8"], "ncal"), await run(["8", "2026"], "ncal"));
});

test("invalid operands and suffixes fail before writing a calendar", async () => {
  for (const [command, args] of [
    ["cal", ["nonsense"]], ["cal", ["2026-02-30"]], ["cal", ["10000"]],
    ["cal", ["--month=8f"]], ["ncal", ["-m", "13f"]], ["ncal", ["-m", "Augustf"]],
    ["ncal", ["-m", "8ff"]], ["ncal", ["-d", "9999-12", "-m", "1f"]],
    ["ncal", ["-d", "0001-01", "-m", "12p"]],
  ] as const) {
    const result = await run([...args], command);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  const limited = await run(["-3", "tomorrow"], "cal", {}, { limits: { maxMonths: 2 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("size limit"));
});

// util-linux 2.41 stops getopt at the first operand when POSIXLY_CORRECT
// is present, including an empty value. No calendar is written on failure.
for (const value of ["1", ""]) {
  const env = { POSIXLY_CORRECT: value, LC_ALL: "C", TZ: "UTC" };
  for (const flag of ["-m", "--help", "--version", "-J", "--iso", "--reform=julian"]) {
    test(`cal treats trailing ${flag} as an operand with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
      assert.deepEqual(await run(["9", "2026", flag], "cal", env), {
        exitCode: 1, stdout: "", stderr: "cal: illegal month value: use 1-12\n",
      });
    });
  }

  test(`cal preserves leading options with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
    for (const args of [
      ["-m", "9", "2026"], ["--help", "9", "2026"], ["--version", "9", "2026"],
      ["--months", "1", "-J", "9", "2026"], ["-n", "1", "--iso", "9", "2026"],
      ["--reform", "julian", "-m", "9", "2026"], ["-hn1", "-m", "9", "2026"],
    ]) {
      const expected = await run(args);
      assert.equal(expected.exitCode, 0);
      assert.equal(expected.stderr, "");
      assert.deepEqual(await run(args, "cal", env), expected);
    }
  });

  test(`cal preserves every operand after the boundary with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
    for (const args of [["9", "--", "2026"], ["-", "--help"], ["", "--help"]]) {
      const expected = await run(["--", ...args]);
      assert.equal(expected.exitCode, 1);
      assert.equal(expected.stdout, "");
      assert.deepEqual(await run(args, "cal", env), expected);
    }
  });

  test(`ncal retains its option ordering with POSIXLY_CORRECT=${JSON.stringify(value)}`, async () => {
    for (const args of [["9", "2026", "-M"], ["9", "2026", "-J"], ["2026", "-m", "9"]]) {
      const expected = await run(args, "ncal");
      assert.equal(expected.exitCode, 0);
      assert.deepEqual(await run(args, "ncal", env), expected);
    }
  });
}

test("cal permutes options when POSIXLY_CORRECT is absent and always honors an explicit terminator", async () => {
  for (const flag of ["-m", "--help", "--version", "-J", "--iso", "--reform=julian"]) {
    const expected = await run([flag, "9", "2026"]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run(["9", "2026", flag]), expected);
    for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }]) {
      assert.deepEqual(await run(["--", "9", "2026", flag], "cal", env), {
        exitCode: 1, stdout: "", stderr: "cal: illegal month value: use 1-12\n",
      });
      assert.deepEqual(await run(["--", "9", "2026"], "cal", env), await run(["9", "2026"]));
    }
  }
});
