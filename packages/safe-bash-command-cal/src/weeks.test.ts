import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal } from "./index.js";

// util-linux 2.40 cal.c: week_number and week_to_day. US weeks contain
// January 1; Monday-first ISO weeks contain January 4.
async function run(args: string[], command: "cal" | "ncal" = "cal") {
  let stdout = "", stderr = "";
  const result = await createCalCommand().execute({
    command, args: createCommandArguments(args).args, cwd: "/",
    env: { LC_ALL: "C", SOURCE_DATE_EPOCH: "0" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  if (result.exitCode === 0) {
    assert.equal(stderr, "");
    assert.equal(stdout, evalSyncCal(command, args, "0", { LC_ALL: "C" }) + "\n");
  } else {
    assert.equal(stdout, "");
    assert.equal(evalSyncCal(command, args, "0", { LC_ALL: "C" }), undefined);
  }
  return { ...result, stdout, stderr };
}

test("horizontal cal prints US weeks and keeps ordinary output unchanged", async () => {
  const result = await run(["-w", "1", "2021"]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout.split("\n").map(line => line.trimEnd()), [
    "     January 2021", "   Su Mo Tu We Th Fr Sa",
    " 1                 1  2", " 2  3  4  5  6  7  8  9",
    " 3 10 11 12 13 14 15 16", " 4 17 18 19 20 21 22 23",
    " 5 24 25 26 27 28 29 30", " 6 31", "",
  ]);
  const plain = await run(["1", "2021"]);
  assert.equal(plain.stdout.split("\n")[1]?.trimEnd(), "Su Mo Tu We Th Fr Sa");
});

test("both cal layouts use ISO weeks on Monday and US weeks on Sunday", async () => {
  for (const monday of [false, true]) {
    const flags = monday ? ["-m"] : [];
    const horizontal = await run([...flags, "-w", "1", "2021"]);
    const expected = monday ? ["53", "1", "2", "3", "4", ""] : ["1", "2", "3", "4", "5", "6"];
    assert.deepEqual(horizontal.stdout.split("\n").slice(2, 8).map(line => line.slice(0, 2).trim()), expected);
    const vertical = await run([...flags, "-v", "-w", "1", "2021"]);
    assert.equal(vertical.stdout.split("\n")[8], "  " + expected.map(week => " " + week.padStart(2)).join(""));
  }
});

test("numeric week selects a month in both layouts and attached short options", async () => {
  for (const layout of [[], ["-v"]]) {
    for (const week of ["--week=20", "-w20", "-mw20"]) {
      const result = await run([...layout, week, "2021"]);
      assert.equal(result.exitCode, 0);
      assert.ok(result.stdout.includes("May 2021"));
      assert.ok(!result.stdout.includes("January"));
    }
  }
  const ncal = await run(["--week=20", "2021"], "ncal");
  assert.ok(ncal.stdout.includes("May 2021"));
  const explicit = await run(["--week=20", "2", "2021"]);
  assert.ok(explicit.stdout.includes("February 2021"));
});

test("invalid and absent ISO weeks fail without output", async () => {
  for (const week of ["", "0", "99", "-1", "1.5", "abc", "53", "54"]) {
    const result = await run(["-m", `--week=${week}`, "2022"]);
    assert.equal(result.exitCode, 1, week);
    assert.ok(result.stderr.includes("week"));
  }
  const remnant = await run(["-m", "--week=53", "2021"]);
  assert.ok(remnant.stdout.includes("January 2021"));
  const last = await run(["-m", "--week=53", "2020"]);
  assert.ok(last.stdout.includes("December 2020"));
});

test("week columns preserve ordinal width, multiple months, and selected-week highlighting", async () => {
  const ordinal = await run(["-j", "-w", "-n", "2", "1", "2021"]);
  assert.equal(ordinal.stdout.split("\n")[1]?.trimEnd(), "    Su  Mo  Tu  We  Th  Fr  Sa      Su  Mo  Tu  We  Th  Fr  Sa");
  const highlighted = await run(["--color=always", "--week=20", "2021"]);
  assert.ok(highlighted.stdout.includes("\u001b[7m20\u001b[0m"));
  const plain = await run(["-h", "--color=always", "--week=20", "2021"]);
  assert.ok(!plain.stdout.includes("\u001b["));
});


test("week numbering handles year ends, the reform, and the rare US week 54", async () => {
  for (const { args, weeks } of [
    { args: ["-m", "12", "2018"], weeks: ["48", "49", "50", "51", "52", "1"] },
    { args: ["12", "2000"], weeks: ["49", "50", "51", "52", "53", "54"] },
    { args: ["9", "1752"], weeks: ["36", "37", "38", "", "", ""] },
    { args: ["-m", "9", "1752"], weeks: ["36", "37", "38", "", "", ""] },
  ]) {
    const result = await run(["-w", ...args]);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.stdout.split("\n").slice(2, 8).map(line => line.slice(0, 2).trim()), weeks);
  }
  const us54 = await run(["--week=54", "2000"]);
  assert.ok(us54.stdout.includes("December 2000"));
  assert.equal((await run(["--week=54", "2001"])).exitCode, 1);
  assert.equal((await run(["-wJ", "2021"])).exitCode, 1);
});

test("BSD ncal keeps clustered week flags without consuming following options", async () => {
  for (const flag of ["j", "J", "h"]) {
    const clustered = await run([`-w${flag}`, "2", "2024"], "ncal");
    const separate = await run(["-w", `-${flag}`, "2", "2024"], "ncal");
    assert.deepEqual(clustered, separate);
  }
});

// BSD ncal 12.1.8 labels the full displayed week, including a final
// Sunday-only column whose Monday belongs to the following month.
for (const { selection, weeks } of [
  { selection: ["1", "2021"], weeks: ["53", "1", "2", "3", "4", "5"] },
  { selection: ["2", "2021"], weeks: ["5", "6", "7", "8", "9", ""] },
  { selection: ["10", "2021"], weeks: ["39", "40", "41", "42", "43", "44"] },
  { selection: ["12", "2023"], weeks: ["48", "49", "50", "51", "52", "1"] },
  { selection: ["-M", "1", "2021"], weeks: ["53", "1", "2", "3", "4", ""] },
  { selection: ["2", "2024"], weeks: ["5", "6", "7", "8", "9", ""] },
]) {
  for (const ordinal of [false, true]) {
    test(`ncal ${ordinal ? "-j " : ""}${selection.join(" ")} labels complete week columns`, async () => {
      const flags = ["-h", ...(ordinal ? ["-j"] : [])];
      const result = await run([...flags, "-w", ...selection], "ncal");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout.split("\n")[8], "  " + weeks.map(week => " " + week.padStart(ordinal ? 3 : 2)).join(""));
      const plain = await run([...flags, ...selection], "ncal");
      assert.deepEqual(result.stdout.split("\n").slice(0, 8), plain.stdout.split("\n").slice(0, 8));
    });
  }
}

test("ncal whole-year output retains the final Sunday week labels", async () => {
  const result = await run(["-h", "-w", "-y", "-c", "3", "2021"], "ncal");
  assert.equal(result.exitCode, 0);
  const rows = result.stdout.split("\n").filter(line => /^\s+\d+(?:\s+\d+)+\s*$/.test(line));
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0]!.trim().split(/\s+/), [
    "53", "1", "2", "3", "4", "5", "5", "6", "7", "8", "9", "9", "10", "11", "12", "13",
  ]);
  assert.deepEqual(rows[3]!.trim().split(/\s+/), [
    "39", "40", "41", "42", "43", "44", "44", "45", "46", "47", "48", "48", "49", "50", "51", "52",
  ]);
});
