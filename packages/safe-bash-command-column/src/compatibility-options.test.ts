import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(args: readonly string[], input = "", options: ColumnCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createColumnCommand(options).execute({
    command: "column", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// Recorded util-linux 2.39.3 output; version text identifies our implementation.
for (const [width, stdout] of [
  [12, "alpha\n  1    red\nb\n  22   blue\nlong\n  333  green\n"],
  [13, "alpha\n   1    red\nb  22   blue\nlong\n   333  green\n"],
  [14, "alpha\n    1    red\nb   22   blue\nlong\n    333  green\n"],
  [20, "alpha  1    red\nb      22   blue\nlong   333  green\n"],
] as const) {
  test(`column retains zero-width noextreme cells at output width ${width}`, async () => {
    assert.deepEqual(await run(["-t", "-c", String(width), "-E", "1"], "alpha 1 red\nb 22 blue\nlong 333 green\n"), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

test("zero-width noextreme overflow preserves separators and output limits", async () => {
  const args = ["-t", "-c12", "-E1", "-o::"];
  const input = "alpha 1 red\nb 22 blue\nlong 333 green\n";
  const stdout = "alpha\n::1  ::red\nb\n::22 ::blue\nlong\n::333::green\n";
  assert.deepEqual(await run(args, input, { limits: { maxOutputBytes: stdout.length, maxSteps: 1000 } }), {
    exitCode: 0, stdout, stderr: "",
  });
  const limited = await run(args, input, { limits: { maxOutputBytes: stdout.length - 1 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, stdout.slice(0, -1));
  assert.ok(limited.stderr.includes("output limit"), limited.stderr);
});

for (const args of [["--columns", "8"], ["--columns=8"], ["--output-width=8"], ["-c8"]]) {
  test(`column output width: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args, "a\nb\nc\n"), { exitCode: 0, stdout: "a\nb\nc\n", stderr: "" });
  });
}

for (const option of ["--table-empty-lines", "--keep-empty-lines", "-L"]) {
  test(`column retains blank table rows: ${option}`, async () => {
    assert.deepEqual(await run(["-t", option], "a 1\n\nb 22\n"), {
      exitCode: 0, stdout: "a  1\n   \nb  22\n", stderr: "",
    });
  });
}

test("column still omits blank table rows by default", async () => {
  assert.deepEqual(await run(["-t"], "a 1\n\nb 22\n"), {
    exitCode: 0, stdout: "a  1\nb  22\n", stderr: "",
  });
});

for (const args of [["--version"], ["-V"], ["--version", "--bad"], ["-Vh"], ["-J", "-V"]]) {
  test(`column version exits without reading files or stdin: ${args.join(" ")}`, async () => {
    let reads = 0;
    const result = await run(["/missing", ...args], "", {}, {
      stdin: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode("unused"); } },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: "column (safe-bash virtual implementation)\n", stderr: "" });
    assert.equal(reads, 0);
  });
}

test("column honors the first information option", async () => {
  const help = await run(["--help"]);
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: column "));
  for (const args of [["-hV"], ["--help", "--version"]]) assert.deepEqual(await run(args), help);
});

test("column version preserves earlier option errors and the end-of-options marker", async () => {
  for (const args of [["--bad", "--version"], ["--version=value"], ["--", "--version"], ["-tx", "--version"]]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  }
});

test("column aliases and version preserve argument, width, row and output limits", async () => {
  for (const [args, input, limits, diagnostic] of [
    [["--columns"], "", {}, "requires an argument"],
    [["--columns=-1"], "", {}, "invalid output width"],
    [["--columns=9"], "", { maxWidth: 8 }, "width limit"],
    [["--table-empty-lines=value"], "", {}, "unsupported option"],
    [["-t", "--table-empty-lines"], "a\n\nb\n", { maxRows: 2 }, "rows limit"],
    [["--version"], "", { maxArgumentBytes: 8 }, "argument limit"],
    [["-V"], "", { maxOutputBytes: 1 }, "output limit"],
  ] as const) {
    const result = await run(args, input, { limits });
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});

// Recorded util-linux column 2.39.3 output: ranges apply only to existing columns.
for (const [range, stdout] of [
  ["1-4", " a   1\nbb  22\n"],
  ["1-2", " a   1\nbb  22\n"],
  ["2-4", "a    1\nbb  22\n"],
  ["3-4", "a   1\nbb  22\n"],
  ["4-1", "a   1\nbb  22\n"],
  ["0-4", " a   1\nbb  22\n"],
  ["1-1000000000", " a   1\nbb  22\n"],
] as const) {
  test(`column intersects right-alignment range ${range} with the table`, async () => {
    assert.deepEqual(await run(["-t", "-R", range], "a 1\nbb 22\n", { limits: { maxSteps: 1000 } }), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

test("column still rejects missing individual columns", async () => {
  for (const name of ["4", "MISSING"]) {
    assert.deepEqual(await run(["-t", "-R", name], "a 1\nbb 22\n"), {
      exitCode: 1, stdout: "", stderr: `column: EINVAL: undefined column name '${name}'\n`,
    });
  }
});

// util-linux 2.39.3 treats an empty delimiter set as one field per record.
for (const args of [["-s", ""], ["--separator="], ["--input-separator="], ["-s", "", "-l", "1"]]) {
  test(`column accepts an empty input separator: ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await run(["-t", ...args], "a b\n", { limits: { maxFields: 1, maxCells: 1, maxSteps: 100 } }), {
      exitCode: 0, stdout: "a b\n", stderr: "",
    });
  });
}

test("column explicit separators preserve spaces and adjacent empty fields", async () => {
  assert.deepEqual(await run(["-t", "-s", ""], "  a b  \n"), {
    exitCode: 0, stdout: "  a b  \n", stderr: "",
  });
  assert.deepEqual(await run(["-t", "-s", ":", "-o", "|"], "a::b\n"), {
    exitCode: 0, stdout: "a||b\n", stderr: "",
  });
});

test("column empty separators preserve input, retention, cell, output and work limits", async () => {
  for (const [input, limits, diagnostic] of [
    ["a b\n", { maxRecordBytes: 2 }, "record"],
    ["a b\nc d\n", { maxCells: 1 }, "cells limit"],
    ["a b\n", { maxRetainedBytes: 1 }, "retention limit"],
    ["a b\n", { maxOutputBytes: 2 }, "output"],
    ["a".repeat(4096) + "\n", { maxSteps: 100 }, "work limit"],
  ] as const) {
    const result = await run(["-t", "--separator="], input, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});

// util-linux 2.39.3 stores separators but ignores them outside table mode.
for (const mode of [[], ["-x"]]) {
  for (const separators of [["-s", ","], ["-o", "|"], ["--separator=,"], ["--input-separator", ","], ["--output-separator=|"], ["-s,", "-o|"]]) {
    test(`column ignores list separators: ${[...mode, ...separators].join(" ")}`, async () => {
      for (const input of ["a\nb\n", "a,b\nc,d\n"]) {
        const expected = await run(mode, input);
        assert.equal(expected.exitCode, 0);
        assert.deepEqual(await run([...mode, ...separators], input), expected);
      }
    });
  }
}

test("column unused separators do not split fields or consume formatting work and output", async () => {
  const limits = { maxFields: 1, maxCells: 2, maxRows: 2, maxSteps: 100, maxOutputBytes: 8 };
  const input = "a,b\nc,d\n";
  const expected = await run([], input, { limits });
  assert.deepEqual(expected, { exitCode: 0, stdout: "a,b\tc,d\n", stderr: "" });
  assert.deepEqual(await run(["-s", ",", "-o", "|".repeat(4096)], input, { limits }), expected);
});

test("column list separators retain argument, row, cell, retention, work and output limits", async () => {
  for (const [limits, diagnostic] of [
    [{ maxArgumentBytes: 5 }, "argument limit"],
    [{ maxRows: 1 }, "rows limit"],
    [{ maxCells: 1 }, "cells limit"],
    [{ maxRetainedBytes: 1 }, "retention limit"],
    [{ maxSteps: 1 }, "work limit"],
    [{ maxOutputBytes: 1 }, "output"],
  ] as const) {
    const result = await run(["-s", ",", "-o", "|"], "a\nb\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});

test("column table selectors still require table mode with list separators", async () => {
  for (const selector of ["-N", "-O", "-H", "-R", "-T", "-W", "-E"]) {
    const result = await run(["-s", ",", "-o", "|", selector, "1"], "a\nb\n");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("table options require -t/--table"), result.stderr);
  }
});

test("column list separators preserve cancellation during input", async () => {
  const controller = new AbortController();
  const reason = new Error("list input cancelled");
  let retired = false;
  await assert.rejects(run(["-s", ",", "-o", "|"], "", {}, {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        yield new TextEncoder().encode("a\n");
        controller.abort(reason);
        controller.signal.throwIfAborted();
      } finally { retired = true; }
    } },
  }), error => error === reason);
  assert.equal(retired, true);
});

// Recorded util-linux 2.39.3 output: empty name-list entries are skipped.
for (const names of ["A,C", "A,,C", ",A,C", "A,C,", ",,A,,,C,,"]) {
  test(`column skips empty table name entries: ${names}`, async () => {
    assert.deepEqual(await run(["-t", "-N", names], "a b\n", { limits: { maxFields: 2 } }), {
      exitCode: 0, stdout: "A  C\na  b\n", stderr: "",
    });
  });
}

test("column long and attached name options skip empty entries in JSON output", async () => {
  for (const args of [["--table-columns=,A,,C,"], ["-N,A,,C,"]]) {
    const result = await run(["-J", ...args], "a b\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: "a", c: "b" }] });
  }
});

test("column name filtering preserves NUL, unnamed JSON and field-limit validation", async () => {
  for (const [args, limits, diagnostic] of [
    [["-t", "-N", "A,,\0,C"], {}, "contain no NUL"],
    [["-J", "-N", ",,,"], {}, "JSON output requires --table-columns"],
    [["-J", "-N", ",A,,"], {}, "name of the column 2 is required"],
    [["-J", "-C", "right"], {}, "JSON output requires --table-columns"],
    [["-t", "-N", ",A,,B,C,"], { maxFields: 2 }, "column names exceed configured field limit"],
    [["-t", "-N", ",A,,C,"], { maxArgumentBytes: 8 }, "argument limit"],
  ] as const) {
    const result = await run(args, "a b\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});

// Recorded separator-prefix behavior from util-linux 2.39.3.
for (const args of [["--sep=,"], ["--sep", ","], ["--s=,"], ["--separato=,"], ["--separator=,"], ["--input-s=,"], ["--sep="]]) {
  test(`column accepts an unambiguous separator prefix: ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await run(["-t", ...args], "a b\n"), {
      exitCode: 0, stdout: "a b\n", stderr: "",
    });
  });
}

test("column resolves exact names before prefixes and splits with abbreviated separators", async () => {
  assert.deepEqual(await run(["--table", "--sep=:", "--output-s=|", "--table-column=name=A", "--table-column=name=B"], "a:b\n"), {
    exitCode: 0, stdout: "A|B\na|b\n", stderr: "",
  });
});

test("column rejects ambiguous, unknown and missing-value prefixes before reading input", async () => {
  for (const args of [["--output=,"], ["--table-h=1"], ["--table-col=A"], ["--sepx=,"], ["--separatorx=,"], ["--sep"], ["--tabl=yes"]]) {
    let reads = 0;
    const result = await run(["-t", ...args], "", {}, {
      stdin: { async *[Symbol.asyncIterator]() { reads++; yield new TextEncoder().encode("a b\n"); } },
    });
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.equal(reads, 0);
  }
});

test("column separator prefixes preserve configured limits", async () => {
  for (const [limits, diagnostic] of [
    [{ maxArgumentBytes: 8 }, "argument limit"],
    [{ maxInputBytes: 2 }, "input"],
    [{ maxRows: 1 }, "rows limit"],
    [{ maxCells: 1 }, "cells limit"],
    [{ maxRetainedBytes: 1 }, "retention limit"],
    [{ maxOutputBytes: 1 }, "output"],
    [{ maxSteps: 1 }, "work limit"],
  ] as const) {
    const result = await run(["-t", "--sep=,"], "a,b\nc,d\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  }
});
