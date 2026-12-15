import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal } from "./index.js";

async function run(args: string[], env: Record<string, string>, command: "cal" | "ncal" = "cal", clock?: () => Date) {
  let stdout = "", stderr = "";
  const result = await createCalCommand({ clock }).execute({
    command, args: createCommandArguments(args).args, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  if (!clock) assert.equal(evalSyncCal(command, args, env.SOURCE_DATE_EPOCH, env), result.exitCode === 0 ? stdout.slice(0, -1) : undefined);
  return { ...result, stdout, stderr };
}

// cal(1): LC_ALL overrides LC_TIME, which overrides LANG. Week layout follows
// the locale unless -s/-m overrides it; month operands accept localized names.
test("locale selects month names, weekday labels and the first weekday", async () => {
  const result = await run(["3", "2026"], { LANG: "de_DE.UTF-8" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout.split("\n").slice(0, 3).map(line => line.trimEnd()), [
    "     März 2026", "Mo Di Mi Do Fr Sa So", "                   1",
  ]);
  const vertical = await run(["3", "2026"], { LANG: "de_DE.UTF-8" }, "ncal");
  assert.equal(vertical.exitCode, 0);
  assert.equal(vertical.stderr, "");
  assert.equal(vertical.stdout.split("\n")[1]?.trimEnd(), "Mo     2  9 16 23 30");
});

test("localized month operands and options retain numeric month behavior", async () => {
  const env = { LC_TIME: "de_DE.UTF-8" };
  const expected = await run(["3", "2026"], env);
  for (const args of [["MÄRZ", "2026"], ["--month=Mär", "2026"], ["1", "März", "2026"]]) {
    assert.deepEqual(await run(args, env), expected);
  }
  assert.deepEqual(await run(["-bmMärz", "2026"], env, "ncal"), expected);
  const invalid = await run(["not-a-month", "2026"], env);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
});

test("locale precedence, C fallback and explicit week starts", async () => {
  for (const env of [{}, { LANG: "C.UTF-8" }, { LANG: "POSIX" },
    { LANG: "de_DE.UTF-8", LC_ALL: "C" }, { LANG: "invalid_locale" }]) {
    const result = await run(["3", "2026"], env);
    assert.equal(result.exitCode, 0);
    assert.ok(result.stdout.includes("March 2026"));
    assert.equal(result.stdout.split("\n")[1]?.trimEnd(), "Su Mo Tu We Th Fr Sa");
  }
  const env = { LANG: "en_US.UTF-8", LC_TIME: "de_DE.UTF-8", LC_ALL: "" };
  assert.ok((await run(["3", "2026"], env)).stdout.includes("März"));
  assert.equal((await run(["-s", "3", "2026"], env)).stdout.split("\n")[1]?.trimEnd(), "So Mo Di Mi Do Fr Sa");
  assert.equal((await run(["-m", "3", "2026"], { LANG: "en_US.UTF-8" })).stdout.split("\n")[1]?.trimEnd(), "Mo Tu We Th Fr Sa Su");
  const british = await run(["3", "2026"], { LANG: "en_GB.UTF-8" });
  assert.equal(british.stdout.split("\n")[1]?.trimEnd(), "Mo Tu We Th Fr Sa Su");
});

// 2026-01-01 00:30 UTC is still December 2025 in Los Angeles.
test("TZ selects the local month and year from reproducible and injected clocks", async () => {
  const now = new Date("2026-01-01T00:30:00Z");
  const epoch = String(now.getTime() / 1000);
  for (const TZ of ["America/Los_Angeles", "PST8PDT", "UTC8"]) {
    const env = { TZ, SOURCE_DATE_EPOCH: epoch };
    const result = await run([], env);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("December 2025"), TZ);
    assert.deepEqual(await run([], { TZ }, "cal", () => now), result);
  }
  for (const TZ of ["UTC", "Asia/Tokyo", ""]) {
    assert.ok((await run([], { TZ, SOURCE_DATE_EPOCH: epoch })).stdout.includes("January 2026"));
  }
  assert.ok((await run(["--date=2027-02"], { TZ: "America/Los_Angeles", SOURCE_DATE_EPOCH: epoch })).stdout.includes("February 2027"));
});


test("Saturday-first locales align dates and invalid virtual dates fail without output", async () => {
  const saturday = await run(["3", "2026"], { LANG: "ar_EG.UTF-8" });
  assert.equal(saturday.exitCode, 0);
  assert.equal(saturday.stdout.split("\n")[2]?.trimEnd(), "    1  2  3  4  5  6");
  for (const env of [{ TZ: "/etc/localtime" }, { SOURCE_DATE_EPOCH: "invalid" }]) {
    const result = await run([], env);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
});
