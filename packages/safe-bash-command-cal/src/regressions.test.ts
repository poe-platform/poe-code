import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { createCalCommand, evalSyncCal } from "./index.js";

function context(args: string[] = []): CommandContext {
  return { command: "cal", args: createCommandArguments(args).args, cwd: "/", env: { UID: "1000" },
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: createBytePipe().writable, stderr: createBytePipe().writable, signal: new AbortController().signal };
}
async function run(command: CommandDefinition, ctx: CommandContext) {
  let stdout = "", stderr = "";
  const result = await command.execute({ ...ctx,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr };
}

for (const [prefix, full] of [
  [["--colo=never"], ["--color=never"]], [["--colo"], ["--color"]],
  [["--sund"], ["--sunday"]], [["--mond"], ["--monday"]],
  [["--ye"], ["--year"]], [["--twel"], ["--twelve"]],
  [["--colu=2"], ["--columns=2"]], [["--colu", "2"], ["--columns", "2"]],
  [["--vers"], ["--version"]], [["--hel"], ["--help"]],
  [["--ref=gregorian"], ["--reform=gregorian"]],
  [["--ref", "julian"], ["--reform", "julian"]], [["--is"], ["--iso"]],
] satisfies [string[], string[]][]) {
  test(`cal accepts ${prefix.join(" ")} like its full spelling`, async () => {
    const args = [...prefix, "9", "1752"];
    const fullArgs = [...full, "9", "1752"];
    const expected = await run(createCalCommand(), context(fullArgs));
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run(createCalCommand(), context(args)), expected);
    assert.equal(evalSyncCal("cal", args), evalSyncCal("cal", fullArgs));
  });
}

test("cal rejects ambiguous prefixes across all long options", async () => {
  for (const flag of ["--mo", "--mon", "--ver", "--col", "--col=2"]) {
    const result = await run(createCalCommand(), context([flag, "9", "2026"]));
    assert.equal(result.exitCode, 1, flag);
    assert.equal(result.stdout, "", flag);
    assert.notEqual(result.stderr, "", flag);
  }
});

test("cal keeps exact long names and option argument boundaries", async () => {
  for (const [args, expectedArgs] of [
    [["--month=9", "2026"], ["9", "2026"]],
    [["--month", "9", "2026"], ["9", "2026"]],
    [["--colu", "--iso"], ["--columns", "--iso"]],
    [["--dat", "--iso"], ["--date", "--iso"]],
    [["-d", "--is"], ["--date", "--is"]],
    [["--", "--ye"], ["--", "--year"]],
  ] satisfies [string[], string[]][]) {
    const result = await run(createCalCommand(), context(args));
    const expected = await run(createCalCommand(), context(expectedArgs));
    assert.equal(result.exitCode, expected.exitCode);
    assert.equal(result.stdout, expected.stdout);
    if (args[0] !== "--") assert.equal(result.stderr, expected.stderr);
  }
});

test("ncal retains its exact long-option dialect", async () => {
  for (const flag of ["--ye", "--sund", "--ref=gregorian"]) {
    const result = await run(createCalCommand(), { ...context([flag, "9", "2026"]), command: "ncal" });
    assert.equal(result.exitCode, 1, flag);
    assert.equal(result.stdout, "", flag);
  }
});

test("cal applies original argument bytes and month bounds to prefixes", async () => {
  const command = createCalCommand({ limits: { maxArgumentBytes: 6, maxMonths: 1 } });
  assert.equal((await run(command, context(["--vers"]))).exitCode, 0);
  assert.equal((await run(command, context(["--version"]))).stderr, "cal: argument list too long\n");
  const result = await run(createCalCommand({ limits: { maxMonths: 1 } }), context(["--twel", "9", "2026"]));
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
});

// util-linux 2.40 cal declares --year and --months mutually exclusive.
for (const flags of [
  ["-y", "-n", "2"], ["-n", "2", "-y"],
  ["--year", "--months=2"], ["--months=2", "--year"],
  ["-yn2"], ["-n2", "-hy"], ["--months=1", "-3", "--year"],
]) {
  test(`cal rejects conflicting selections ${flags.join(" ")} in both execution paths`, async () => {
    const args = [...flags, "9", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("--year"));
    assert.ok(result.stderr.includes("--months"));
    assert.ok(result.stderr.includes("mutually exclusive"));
    assert.equal(evalSyncCal("cal", args), undefined);
  });
}

test("conflicting selections fail before consulting the clock or rendering ncal", async () => {
  const args = ["--year", "--months=2", "9", "2026"];
  const result = await run(createCalCommand({ clock() { assert.fail("must validate options before reading the clock"); } }), {
    ...context(args), command: "ncal",
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("mutually exclusive"));
  assert.equal(evalSyncCal("ncal", args), undefined);
});

test("year and month count selections still work independently", async () => {
  for (const [flag, expected, absent] of [
    ["--year", "January", "2027"], ["--months=2", "October 2026", "November"],
  ] as const) {
    const args = [flag, "9", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(expected));
    assert.ok(!result.stdout.includes(absent));
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  }
});

for (const count of [2, 3]) {
  test(`--span centers ${count} months in both calendar commands and preserves Monday`, async () => {
    const expected = ["August 2026", "September 2026", "October 2026"].slice(0, count);
    let output: string | undefined;
    for (const name of ["cal", "ncal"] as const) {
      for (const flags of [["-M", "--span", "-N"], ["-N", "-M", "--span"], ["--span", "-M", "-N"],
        ...(name === "ncal" ? [["-M", "--span"], ["--span", "-M"]] : [])]) {
        const args = [...flags, "-n", String(count), "9", "2026"];
        const result = await run(createCalCommand({ limits: { maxMonths: count } }), { ...context(args), command: name });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(result.stdout.match(/[A-Z][a-z]+ [0-9]+/g), expected);
        assert.ok(result.stdout.split("\n")[1]!.startsWith("Mo "));
        assert.equal(evalSyncCal(name, args) + "\n", result.stdout);
        output ??= result.stdout;
        assert.equal(result.stdout, output);
      }
    }
  });
}

test("ncal keeps the standalone and grouped BSD -S Sunday selection", async () => {
  for (const flags of [["-M", "-S"], ["-MS"]]) {
    const args = [...flags, "-n", "3", "9", "2026"];
    const result = await run(createCalCommand(), { ...context(args), command: "ncal" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.match(/[A-Z][a-z]+ [0-9]+/g), ["September 2026", "October 2026", "November 2026"]);
    assert.ok(result.stdout.split("\n")[1]!.startsWith("Su "));
    assert.equal(evalSyncCal("ncal", args) + "\n", result.stdout);
  }
});

// util-linux 2.40 cal.c centers spans by subtracting floor(count / 2).
for (const layout of [[], ["-N"]]) {
  for (const [count, month, year, expected] of [
    [2, "9", "2026", ["August 2026", "September 2026"]],
    [3, "9", "2026", ["August 2026", "September 2026", "October 2026"]],
    [4, "9", "2026", ["July 2026", "August 2026", "September 2026", "October 2026"]],
    [2, "1", "2026", ["December 2025", "January 2026"]],
    [2, "2", "1", ["January 1", "February 1"]],
    [2, "12", "9999", ["November 9999", "December 9999"]],
  ] as const) {
    test(`cal ${layout.join(" ")} centers ${count} months around ${month}/${year}`, async () => {
      const args = [...layout, "-S", "-n", String(count), month, year];
      const result = await run(createCalCommand({ limits: { maxMonths: count } }), context(args));
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout.match(/[A-Z][a-z]+ [0-9]+/g), expected);
      assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
    });
  }

  test(`cal ${layout.join(" ")} rejects centered spans above maxMonths before rendering`, async () => {
    const result = await run(createCalCommand({
      limits: { maxMonths: 3 },
      clock() { assert.fail("must reject the month count before reading the clock or rendering"); },
    }), context([...layout, "-S", "-n", "4", "9", "2026"]));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}

test("all calendar spans enforce maxMonths", async () => {
  for (const args of [["-A", "3"], ["-B", "3"], ["-3"], ["-y"], ["2026"], ["-A", "Infinity"], ["-B", "1.5"]]) {
    const result = await run(createCalCommand({ limits: { maxMonths: 2 } }), context(args));
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
  }
});
test("calendar spans reject years outside 1..9999 before rendering", async () => {
  for (const layout of [[], ["-N"]]) {
    for (const args of [
      ["-3", "1", "1"], ["-S", "-n", "2", "1", "1"], ["-S", "-n", "4", "2", "1"],
      ["-S", "-n", "4", "12", "9999"], ["-S", "-n", "5", "1", "1"],
      ["-S", "-n", "30", "1", "1"], ["-B", "15", "1", "1"],
      ["-3", "12", "9999"], ["-n", "2", "12", "9999"],
      ["-A", "1", "12", "9999"],
    ]) {
      const input = [...layout, ...args];
      const result = await run(createCalCommand(), context(input));
      assert.equal(result.exitCode, 1, input.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("year range"));
      assert.equal(evalSyncCal("cal", input), undefined);
    }
    for (const args of [["1", "1"], ["12", "9999"], ["-3", "2", "1"], ["-3", "11", "9999"], ["1"], ["9999"]]) {
      const input = [...layout, ...args];
      const result = await run(createCalCommand(), context(input));
      assert.equal(result.exitCode, 0, input.join(" "));
      assert.equal(result.stdout, evalSyncCal("cal", input) + "\n");
    }
  }
});

test("day operands respect month lengths, leap years and the 1752 reform", async () => {
  for (const name of ["cal", "ncal"] as const) {
    for (const args of [
      ["notaday", "1", "2026"], ["99", "2", "2026"], ["0", "1", "2026"],
      ["1.5", "1", "2026"], ["1e1", "1", "2026"], ["", "1", "2026"],
      ["29", "2", "2026"], ["29", "2", "1900"], ["31", "4", "2026"],
      ...Array.from({ length: 11 }, (_, i) => [String(i + 3), "9", "1752"]),
    ]) {
      const result = await run(createCalCommand(), { ...context(args), command: name });
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid date"));
      assert.equal(evalSyncCal(name, args), undefined);
    }
    for (const args of [["29", "2", "2024"], ["29", "2", "1700"], ["2", "9", "1752"], ["14", "9", "1752"], ["31", "12", "9999"]]) {
      const result = await run(createCalCommand(), { ...context(args), command: name });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, evalSyncCal(name, args) + "\n");
    }
  }
});

test("long week options match the short option in both execution paths", async () => {
  for (const name of ["cal", "ncal"] as const) {
    const expected = await run(createCalCommand(), { ...context(["-w", "1", "2026"]), command: name });
    for (const option of ["--week", "--week=2"]) {
      const args = [option, "1", "2026"];
      const result = await run(createCalCommand(), { ...context(args), command: name });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, expected.stdout);
      assert.equal(result.stdout, evalSyncCal(name, args) + "\n");
    }
  }
});
test("both layouts yield to cancellation during multi-month rendering", async () => {
  for (const args of [["-n", "5000"], ["-N", "-n", "5000"]]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 0);
    try {
      await assert.rejects(run(createCalCommand(), { ...context(args), signal: controller.signal }), { name: "AbortError" });
    } finally { clearTimeout(timer); }
  }
});

test("combined offsets accept the quota boundary and reject the next month", async () => {
  const command = createCalCommand({ limits: { maxMonths: 3 } });
  assert.equal((await run(command, context(["-A", "1", "-B", "1"]))).exitCode, 0);
  assert.equal((await run(command, context(["-A", "2", "-B", "1"]))).exitCode, 1);
});

for (const [label, args, expected] of [
  ["January", ["1", "2024"], "    January 2024      \nSu     7 14 21 28   \nMo  1  8 15 22 29   "],
  ["annual Sunday row", ["-h", "2024"], "                                  2024\n    January           February          March             April             \nSu     7 14 21 28        4 11 18 25        3 10 17 24 31     7 14 21 28   "],
  ["three months", ["-h", "-3", "1", "2024"], "    December 2023     January 2024      February 2024     \nSu     3 10 17 24 31     7 14 21 28        4 11 18 25   "],
  ["Julian year", ["-h", "-j", "2024"], "                                  2024\n    January                 February                March                   \nSu       7  14  21  28          35  42  49  56          63  70  77  84  91"],
] as const) {
  test(`ncal defaults to Sunday-first ${label} in both execution paths`, async () => {
    const result = await run(createCalCommand(), { ...context([...args]), command: "ncal" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.split("\n").slice(0, expected.split("\n").length).join("\n"), expected);
    assert.equal(evalSyncCal("ncal", args) + "\n", result.stdout);
  });
}

test("ncal uses Monday-first rows only when requested", async () => {
  for (const args of [["-M", "1", "2024"], ["-hM", "1", "2024"]]) {
    const result = await run(createCalCommand(), { ...context(args), command: "ncal" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.split("\n")[1], "Mo  1  8 15 22 29   ");
    assert.equal(evalSyncCal("ncal", args) + "\n", result.stdout);
  }
});

for (const name of ["cal", "ncal"] as const) {
  for (const [flags, firstDay] of [
    [["-N"], "Su"],
    [["-hN"], "Su"],
    [["-s", "-N"], "Su"],
    [["-N", "-s"], "Su"],
    [["-sN"], "Su"],
    [["-Ns"], "Su"],
    [["-M", "-N"], "Mo"],
    [["-N", "-M"], "Mo"],
    [["-MN"], "Mo"],
    [["-NM"], "Mo"],
    [["-M", "-s", "-N"], "Su"],
    [["-MsN"], "Su"],
    [["-s", "-M", "-N"], "Mo"],
    [["-sMN"], "Mo"],
  ] as const) {
    test(`${name} ${flags.join(" ")} preserves the week start in both execution paths`, async () => {
      const expected = await run(createCalCommand(), {
        ...context([...(firstDay === "Mo" ? ["-M"] : []), "5", "2024"]),
        command: "ncal",
      });
      assert.equal(expected.exitCode, 0);
      assert.equal(expected.stdout.split("\n")[1]?.slice(0, 2), firstDay);

      const args = [...flags.map(flag => name === "ncal" ? flag.replaceAll("s", "S") : flag), "5", "2024"];
      const result = await run(createCalCommand(), { ...context(args), command: name });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected.stdout);
      assert.equal(evalSyncCal(name, args) + "\n", expected.stdout);
    });
  }
}

// util-linux 2.40 cal(1): -m is Monday-first; BSD ncal retains -m month.
test("cal Monday options preserve positional dates and ncal month selection", async () => {
  for (const flag of ["-m", "-hm", "--monday", "-M"]) {
    const args = [flag, "9", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.split("\n").slice(0, 3).map(line => line.trimEnd()), [
      "   September 2026", "Mo Tu We Th Fr Sa Su", "    1  2  3  4  5  6",
    ]);
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  }
  for (const [name, args] of [
    ["cal", ["--month=9", "2026"]], ["ncal", ["-b", "-m", "9", "2026"]],
    ["ncal", ["-bm9", "2026"]], ["cal", ["-m", "-s", "9", "2026"]],
  ] as const) {
    const result = await run(createCalCommand(), { ...context([...args]), command: name });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.split("\n")[1]?.trimEnd(), "Su Mo Tu We Th Fr Sa");
    assert.equal(evalSyncCal(name, args) + "\n", result.stdout);
  }
});

test("cal vertical options use weekday rows without changing week start", async () => {
  for (const flag of ["-v", "--vertical", "-hv"]) {
    const args = ["-m", flag, "9", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.split("\n").slice(0, 3).map(line => line.trimEnd()), [
      "    September 2026", "Mo     7 14 21 28", "Tu  1  8 15 22 29",
    ]);
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  }
});

test("cal twelve-month spans start at the requested month and honor columns", async () => {
  for (const flags of [["-Y", "-c", "2"], ["--twelve", "--columns=2"], ["-hYc2"]]) {
    const args = [...flags, "9", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const headers = result.stdout.split("\n").filter(line => line.includes("2026") || line.includes("2027"));
    assert.equal(headers.length, 6);
    assert.equal(headers[0]?.trimEnd(), "   September 2026         October 2026");
    assert.equal(headers.at(-1)?.trimEnd(), "     July 2027            August 2027");
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  }
  for (const layout of [[], ["-v"]]) {
    const args = [...layout, "-y", "--columns", "1", "2026"];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.split("\n").filter(line => line.includes("January") || line.includes("February")).length, 2);
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  }
  const auto = ["-Y", "--columns=auto", "9", "2026"];
  assert.equal((await run(createCalCommand(), context(auto))).stdout,
    (await run(createCalCommand(), context(["-Y", "-c", "3", "9", "2026"]))).stdout);
  assert.equal(evalSyncCal("cal", auto), evalSyncCal("cal", ["-Y", "-c3", "9", "2026"]));
});

test("new calendar options validate columns and preserve month and year limits", async () => {
  for (const args of [["-c"], ["--columns="], ["-c0"], ["-c", "-1"], ["-hc1.5"], ["--columns=Infinity"], ["-Y", "12", "9999"]]) {
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.equal(evalSyncCal("cal", args), undefined);
  }
  const args = ["-Y", "-v", "-c2", "9", "2026"];
  const limited = await run(createCalCommand({ limits: { maxMonths: 11 } }), context(args));
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("size limit"));
  assert.equal((await run(createCalCommand({ limits: { maxMonths: 12 } }), context(args))).exitCode, 0);
});

// util-linux 2.40 cal -j keeps nominal ordinals across the British reform:
// September 2 (246) is followed by September 14 (258), not ordinal 247.
for (const [month, year, rows] of [
  ["9", "1752", [
    "        245 246 258 259 260",
    "261 262 263 264 265 266 267",
    "268 269 270 271 272 273 274",
    "", "", "",
  ]],
  ["10", "1752", [
    "275 276 277 278 279 280 281",
    "282 283 284 285 286 287 288",
    "289 290 291 292 293 294 295",
    "296 297 298 299 300 301 302",
    "303 304 305", "",
  ]],
  ["9", "1753", [
    "                        244",
    "245 246 247 248 249 250 251",
    "252 253 254 255 256 257 258",
    "259 260 261 262 263 264 265",
    "266 267 268 269 270 271 272",
    "273",
  ]],
] as const) {
  test(`cal -j preserves nominal day-of-year numbers in ${month}/${year}`, async () => {
    const args = ["-j", month, year];
    const result = await run(createCalCommand(), context(args));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.split("\n").slice(2, 8).map(line => line.trimEnd()), rows);
    assert.equal(evalSyncCal("cal", args) + "\n", result.stdout);
  });
}

test("ncal -j preserves reform ordinals in weekday rows and at year end", async () => {
  const args = ["-j", "9", "1752"];
  const result = await run(createCalCommand(), { ...context(args), command: "ncal" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout.split("\n").slice(1, 8).map(line => line.trimEnd()), [
    "Su     261 268", "Mo     262 269", "Tu 245 263 270", "We 246 264 271",
    "Th 258 265 272", "Fr 259 266 273", "Sa 260 267 274",
  ]);
  assert.equal(evalSyncCal("ncal", args) + "\n", result.stdout);
  const december = await run(createCalCommand(), { ...context(["-j", "12", "1752"]), command: "ncal" });
  assert.equal(december.exitCode, 0);
  assert.equal(december.stderr, "");
  assert.equal(december.stdout.split("\n")[1]?.trimEnd(), "Su     338 345 352 359 366");
});

// Recorded calendar rules from util-linux 2.40 cal(1) and FreeBSD 14 ncal(1).
test("historical modes select leap rules, omitted dates and weekdays", async () => {
  for (const [name, flags, date, expected] of [
    ["ncal", ["-J"], ["29", "2", "1900"], "Tu  1  8 15 22 29"],
    ["ncal", ["-hJ"], ["29", "2", "1900"], "Tu  1  8 15 22 29"],
    ["cal", ["--reform=julian", "-v"], ["29", "2", "1900"], "Tu  1  8 15 22 29"],
    ["cal", ["--iso"], ["2", "1700"], "    1  2  3  4  5  6"],
    ["cal", ["--reform", "1752"], ["9", "1752"], "       1  2 14 15 16"],
    ["ncal", ["-s", "IT", "-b"], ["10", "1582"], "    1  2  3  4 15 16"],
    ["ncal", ["-hsRU", "-b"], ["2", "1918"], "            14 15 16"],
  ] as const) {
    const args = [...flags, ...date];
    const result = await run(createCalCommand(), { ...context(args), command: name });
    assert.equal(result.exitCode, 0, args.join(" "));
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes(expected), result.stdout);
    assert.equal(evalSyncCal(name, args) + "\n", result.stdout);
  }
});

test("historical date validation rejects omitted days and unknown reforms", async () => {
  for (const [name, args] of [
    ["cal", ["--iso", "29", "2", "1700"]],
    ["cal", ["--reform=1582", "10", "1582"]],
    ["cal", ["--reform"]],
    ["ncal", ["-s", "XX"]],
    ["ncal", ["-s", "IT", "5", "10", "1582"]],
    ["ncal", ["-sRU", "1", "2", "1918"]],
  ] as const) {
    const result = await run(createCalCommand(), { ...context([...args]), command: name });
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.equal(evalSyncCal(name, args), undefined);
  }
});

test("ncal lists country switches and marks the selected country", async () => {
  const args = ["-s", "IT", "-p"];
  const result = await run(createCalCommand(), { ...context(args), command: "ncal" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("* IT Italy"), result.stdout);
  assert.ok(result.stdout.includes("1582-10-04"), result.stdout);
  assert.ok(result.stdout.includes("GB United Kingdom"), result.stdout);
  assert.equal(evalSyncCal("ncal", args) + "\n", result.stdout);
});
