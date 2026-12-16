import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand, type DateCommandsOptions } from "./index.js";
import { evalSyncDate } from "./date.js";

const clock = () => Date.UTC(2024, 5, 19, 12, 34, 56);
async function run(args: string[], options: DateCommandsOptions = {}, stdin = "") {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand({ clock, ...options }).execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(stdin), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// FreeBSD date(1), bin/date/vary.c: named adjustments select the same or
// next/previous weekday/month; unsigned names set the current week/year.
for (const [adjustment, expected] of [
  ["+mon", "2024-06-24"], ["-Monday", "2024-06-17"], ["Monday", "2024-06-17"],
  ["+Wed", "2024-06-19"], ["-wednesday", "2024-06-19"],
  ["January", "2024-01-19"], ["+JAN", "2025-01-19"], ["-December", "2023-12-19"],
  ["+June", "2024-06-19"], ["-Jun", "2024-06-19"], ["+1w", "2024-06-26"],
] as const) {
  test(`BSD named adjustment ${adjustment} works in both execution paths`, async () => {
    const args = ["-u", "-d", "2024-06-19 12:34:56", "-v" + adjustment, "+%F %T"];
    const stdout = expected + " 12:34:56\n";
    assert.deepEqual(await run(args), { exitCode: 0, stdout, stderr: "" });
    assert.equal(evalSyncDate(args, undefined), stdout);
  });
}

test("named adjustments clamp month ends and compose in order across DST", async () => {
  assert.deepEqual(await run(["-d", "2024-01-31", "-v+February", "-v+mon", "+%F"]),
    { exitCode: 0, stdout: "2024-03-04\n", stderr: "" });
  assert.deepEqual(await run(["-d", "2024-03-09 12:00", "-v+mon", "+%F %T %z"], { defaultTimeZone: "America/New_York" }),
    { exitCode: 0, stdout: "2024-03-11 12:00:00 -0400\n", stderr: "" });
});

for (const [format, input, expected] of [
  ["%Y-%m-%d %H:%M:%S", "2024-02-29 10:20:30", "2024-02-29 10:20:30"],
  ["%d/%m/%Y %T", "29/02/2024 10:20:30", "2024-02-29 10:20:30"],
  ["%b %e %Y %I:%M:%S %p", "Feb  9 2024 12:20:30 AM", "2024-02-09 00:20:30"],
  ["%B %d %y %r", "February 29 24 01:20:30 PM", "2024-02-29 13:20:30"],
  ["%FT%T%z", "2024-02-29T10:20:30+0230", "2024-02-29 07:50:30"],
  ["%Y%m%d%H%M%S", "20240229102030", "2024-02-29 10:20:30"],
  ["%F %% %T", "2024-02-29 % 10:20:30", "2024-02-29 10:20:30"],
] as const) {
  test(`BSD formatted input ${format} works in both execution paths`, async () => {
    const args = ["-uj", "-f", format, input, "+%F %T"];
    assert.deepEqual(await run(args), { exitCode: 0, stdout: expected + "\n", stderr: "" });
    assert.equal(evalSyncDate(args, undefined), expected + "\n");
  });
}

test("BSD format input inherits unspecified clock fields and accepts grouped/reordered flags", async () => {
  assert.deepEqual(await run(["-f%F", "2024-02-29", "-uj", "-v+mon", "+%F %T"]),
    { exitCode: 0, stdout: "2024-03-04 12:34:56\n", stderr: "" });
  assert.deepEqual(await run(["-ujf%H:%M", "01:02", "+%F %T"]),
    { exitCode: 0, stdout: "2024-06-19 01:02:56\n", stderr: "" });
});

test("GNU file/stdin input remains distinct from BSD formatted input", async () => {
  for (const flags of [["-f", "-"], ["-j", "--file=-"]]) {
    assert.deepEqual(await run([...flags, "+%F"], {}, "2024-01-02\n2024-03-04\n"),
      { exitCode: 0, stdout: "2024-01-02\n2024-03-04\n", stderr: "" });
  }
});

for (const args of [
  ["-j", "-f", "%F"], ["-j", "-f", "%F", "2024/02/29"],
  ["-j", "-f", "%F", "2024-02-30"], ["-j", "-f", "%Q", "2024"],
  ["-j", "-f", "%F", "2024-02-29", "extra"],
  ["-j", "-f", "%F", "2024-02-29", "-d", "now"],
  ["-j", "-f", "%F", "2024-02-29", "--file=-"],
  ["-v+Notaday"], ["-s", "2024-02-29"], ["202402291020"],
]) {
  test(`invalid BSD input is rejected: ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.equal(evalSyncDate(args, undefined), undefined);
  });
}

test("BSD input obeys argument and output limits", async () => {
  await assert.rejects(run(["-j", "-f", "%F", "2024-02-29"], { limits: { maxArgumentBytes: 8 } }), { code: "EFBIG" });
  await assert.rejects(run(["-j", "-f", "%F", "2024-02-29", "+%F"], { limits: { maxOutputBytes: 5 } }), { code: "EFBIG" });
});
