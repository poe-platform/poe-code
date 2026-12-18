import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal, type CalCommandsOptions } from "./index.js";

const epoch = String(Date.parse("2026-09-26T23:30:00Z") / 1000);
async function run(args: string[], command: "cal" | "ncal" = "ncal", env: Record<string, string> = {}, terminal = false, options: CalCommandsOptions = {}) {
  env = { SOURCE_DATE_EPOCH: epoch, ...env };
  let stdout = "", stderr = "";
  const result = await createCalCommand(options).execute({
    command, args: createCommandArguments(args).args, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    shellPredicates: { terminal: fd => fd === 1 && terminal, variable: () => false, reference: () => false, option: () => false },
    signal: new AbortController().signal,
  });
  if (!terminal && !options.limits && !options.clock) {
    assert.equal(evalSyncCal(command, args, env.SOURCE_DATE_EPOCH, env), result.exitCode === 0 ? stdout.slice(0, -1) : undefined);
  }
  return { ...result, stdout, stderr };
}

// FreeBSD 14 ncal(1): -e is Western Easter, -o Orthodox; -J displays
// Orthodox Easter in the Julian calendar. C locale uses "%B %e %Y".
test("ncal Easter dates use Western and Orthodox computus", async () => {
  for (const [flags, year, expected] of [
    [["-e"], "2026", "April  5 2026"], [["-o"], "2026", "April 12 2026"],
    [["-Jo"], "2026", "March 30 2026"], [["-eJ"], "2026", "April  5 2026"],
    [["-e"], "2024", "March 31 2024"], [["-o"], "2024", "May  5 2024"],
    [["-oJ"], "2024", "April 22 2024"], [["-eo"], "2025", "April 20 2025"],
    [["-e"], "1582", "April 25 1582"], [["-Je"], "1582", "April 15 1582"],
  ] as const) {
    assert.deepEqual(await run([...flags, year]), { exitCode: 0, stdout: expected + "\n", stderr: "" });
  }
  assert.deepEqual(await run(["-e"]), { exitCode: 0, stdout: "April  5 2026\n", stderr: "" });
  assert.equal((await run(["-e", "2026"], "ncal", { LC_ALL: "de_DE.UTF-8" })).stdout, " 5 April 2026\n");
  assert.equal((await run(["-Ne", "2026"], "cal")).stdout, "April  5 2026\n");
});

test("Easter rejects invalid years, month operands and cal mode", async () => {
  for (const args of [["-e", "0"], ["-o", "10000"], ["-e", "April"], ["-e", "4", "2026"], ["-Ce", "2026"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  assert.equal((await run(["-e", "2026"], "cal")).exitCode, 1);
  assert.equal((await run(["-e", "2026"], "ncal", {}, false, { limits: { maxMonths: 1 } })).stdout, "April  5 2026\n");
});

test("BSD ncal rejects conflicting span and month selections", async () => {
  for (const args of [
    ["-3", "-A", "2", "-y", "2026"], ["-A2", "-3"], ["-3B1"], ["-3y"],
    ["-3", "2026"], ["-m", "9", "8", "2026"], ["-ym9", "2026"],
    ["-y", "9", "2026"], ["-yA1"], ["-B1", "-y"],
    ["-A1", "-A2"], ["-m9", "-m10"],
  ]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  for (const args of [["-3", "9", "2026"], ["-3m9", "2026"], ["-A2", "-B1", "9", "2026"], ["-y", "2026"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, args.join(" "));
    assert.equal(result.stderr, "");
  }
  assert.equal((await run(["-y", "9", "2026"], "cal")).exitCode, 0);
});

const reverse = (day: string) => `\u001b[7m${day}\u001b[0m`;
const plain = (text: string) => text.replaceAll("\u001b[7m", "").replaceAll("\u001b[0m", "");

test("highlighting preserves horizontal, vertical, multi-month and annual spacing", async () => {
  for (const [command, flags] of [
    ["cal", []], ["ncal", []], ["cal", ["-3"]], ["ncal", ["-3"]],
    ["cal", ["-y"]], ["ncal", ["-y"]], ["cal", ["-j"]], ["ncal", ["-j"]],
  ] as const) {
    const date = flags.some(flag => flag === "-y") ? ["2026"] : ["9", "2026"];
    const args = [...flags, "-H2026-09-02", ...date];
    const result = await run(["--color=always", ...args], command);
    const uncolored = await run(["--color=never", ...args], command);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(reverse(flags.some(flag => flag === "-j") ? "245" : " 2")));
    assert.equal(plain(result.stdout), uncolored.stdout);
    assert.equal(result.stdout.split("\u001b[7m").length, 2);
  }
});

test("color auto follows the virtual output descriptor and no-highlight overrides color", async () => {
  const args = ["-H", "2026-09-02", "9", "2026"];
  for (const color of [[], ["--color"], ["--color=auto"]]) {
    assert.ok((await run([...color, ...args], "cal", {}, true)).stdout.includes(reverse(" 2")));
    assert.ok(!(await run([...color, ...args], "cal")).stdout.includes("\u001b"));
  }
  for (const flags of [["-h"], ["--no-highlight"], ["-hj"], ["--color=never"]]) {
    assert.ok(!(await run(["--color=always", ...flags, ...args], "cal", {}, true)).stdout.includes("\u001b"));
  }
  assert.ok((await run(["--color=always", "2", "9", "2026"], "cal")).stdout.includes(reverse(" 2")));
  assert.ok((await run(["--color=always"], "cal")).stdout.includes(reverse("26")));
  assert.ok((await run(["--color=always"], "cal", { TZ: "Asia/Tokyo" })).stdout.includes(reverse("27")));
  assert.ok(!(await run(["--color=always", "-H2026-10-02", "9", "2026"], "cal")).stdout.includes("\u001b"));
});

test("highlight dates validate the calendar and color modes reject unknown values", async () => {
  for (const args of [
    ["-H"], ["-H2026-02-29"], ["-H2026-13-01"], ["-H2026-09"],
    ["-H2026-09-00"], ["-H1752-09-10"], ["-H2026-09-02junk"],
    ["--color=invalid"], ["--color="],
  ]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
  const leap = await run(["-J", "--color=always", "-H1900-02-29", "2", "1900"]);
  assert.equal(leap.exitCode, 0);
  assert.ok(leap.stdout.includes(reverse("29")));
});
