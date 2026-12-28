import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { cell } from "./display.js";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";
import { ColumnBudget } from "./internal.js";
import { settings } from "./options.js";
import { jsonOutput } from "./table.js";

async function run(args: readonly string[], input: string | Uint8Array, options: ColumnCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await createColumnCommand(options).execute({
      command: "column", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { assert.ok(bytes.length <= 8192); stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Recorded util-linux 2.39.3 results, LC_ALL=C.UTF-8. Tabs retained inside
// fields remain literal bytes; their eight-column stops still determine layout.
for (const [args, input, stdout] of [
  [["-c", "0"], "a\tb\n", "a\tb\n"],
  [["-t", "-s", ""], "a\tb\n", "a\tb\n"],
  [["-t", "-s", ":"], "a\tb\n", "a\tb\n"],
  [["-t", "-l", "1"], "a\tb\n", "a\tb\n"],
  [["-c", "1"], "\tab\n", "\tab\n"],
  [["-c", "80"], "ab\t\n", "ab\t\n"],
  [["-t", "-s", ""], "a\tb\tc\n", "a\tb\tc\n"],
  [["-c", "0"], "界\tb\n", "界\tb\n"],
  [["-c", "32"], "界\tb\nx\n", "界\tb\tx\n"],
  [["-t", "-s", ":"], "界\tb\n", "界\tb\n"],
  [["-c", "0"], "a\tb\nx\ty\n", "a\tb\nx\ty\n"],
  [["-c", "80"], "a\tb\nx\ty\n", "a\tb\tx\ty\n"],
  [["-x", "-c", "40"], "a\tb\nx\ty\n", "a\tb\tx\ty\n"],
  [["-t", "-s", ""], "a\tb\nx\ty\n", "a\tb\nx\ty\n"],
  [["-t", "-s", ":"], "a\tb\nx\ty\n", "a\tb\nx\ty\n"],
  [["-t"], "a\tb\n", "a  b\n"],
  [["-t"], "a\tb\nx\ty\n", "a  b\nx  y\n"],
  [["-t", "-s", ""], "a       b\n", "a       b\n"],
  [["-J", "-s", "", "-N", "A"], "a\tb\n",
    '{\n   "table": [\n      {\n         "a": "a\\tb"\n      }\n   ]\n}\n'],
] as const) {
  test(`column preserves input tabs: ${JSON.stringify({ args, input })}`, async () => {
    assert.deepEqual(await run(args, input), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const args of [["-c", "0"], ["-t", "-s", ""]]) {
  test(`column accounts literal tab bytes separately from display width: ${args.join(" ")}`, async () => {
    const limits = { maxWidth: 9, maxOutputBytes: 4 };
    assert.deepEqual(await run(args, "a\tb\n", { limits }), {
      exitCode: 0, stdout: "a\tb\n", stderr: "",
    });
    for (const [reduced, diagnostic] of [
      [{ maxWidth: 8 }, "display width"],
      [{ maxOutputBytes: 3 }, "output"],
      [{ maxSteps: 1 }, "work"],
    ] as const) {
      const result = await run(args, "a\tb\n", { limits: { ...limits, ...reduced } });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
    }
  });
}

// Expected bytes follow util-linux 2.39.3's mbs_safe_encode_to_buffer/jsonwrt.
const bellInput = Uint8Array.of(0x61, 0x07, 0x62, 0x20, 0x63, 0x0a);
const bellJson = '{\n   "table": [\n      {\n         "a": "a\\u0007b",\n         "b": "c"\n      }\n   ]\n}\n';

test("column escapes BEL for humans and preserves it in JSON", async () => {
  assert.deepEqual(await run(["-t"], bellInput), {
    exitCode: 0, stdout: "a\\x07b  c\n", stderr: "",
  });
  const json = await run(["-J", "-N", "A,B"], bellInput);
  assert.deepEqual(json, { exitCode: 0, stdout: bellJson, stderr: "" });
  assert.deepEqual(JSON.parse(json.stdout), { table: [{ a: "a\x07b", b: "c" }] });
  assert.deepEqual(await run(["-t"], "axb c\n"), { exitCode: 0, stdout: "axb  c\n", stderr: "" });
  assert.deepEqual(await run(["-J", "-N", "A,B"], "axb c\n"), {
    exitCode: 0, stdout: bellJson.replace("\\u0007", "x"), stderr: "",
  });
});

test("column aligns four printed escape characters with neighboring rows", async () => {
  assert.deepEqual(await run(["-t"], "a\x07b c\nx dd\n"), {
    exitCode: 0, stdout: "a\\x07b  c\nx       dd\n", stderr: "",
  });
});

test("column safely escapes ASCII and multibyte nonprinting scalars per UTF-8 byte", async () => {
  assert.deepEqual(await run(["-t"], "a\x00\x08\x1b\x7f\u0085\u2028\u202eb c\n"), {
    exitCode: 0, stdout: "a\\x00\\x08\\x1b\\x7f\\xc2\\x85\\xe2\\x80\\xa8\\xe2\\x80\\xaeb  c\n", stderr: "",
  });
});

for (const [args, expected] of [[["-t"], "a\\x07b  c\n"], [["-J", "-N", "A,B"], bellJson]] as const) {
  test(`column admits escaped output and retention boundaries in ${args[0]}`, async () => {
    const limits = { maxWidth: 6, maxRetainedBytes: 192, maxOutputBytes: Buffer.byteLength(expected) };
    assert.deepEqual(await run(args, bellInput, { limits }), { exitCode: 0, stdout: expected, stderr: "" });
    for (const [reduced, diagnostic] of [
      [{ maxWidth: 5 }, "display width"],
      [{ maxRetainedBytes: 191 }, "retention"],
      [{ maxOutputBytes: limits.maxOutputBytes - 1 }, "output"],
      [{ maxSteps: 1 }, "work"],
    ] as const) {
      const result = await run(args, bellInput, { limits: { ...limits, ...reduced } });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
      assert.equal(result.stdout.includes("\x07"), false);
    }
  });

  test(`column bounds expanded ${args[0]} output chunks`, async () => {
    const input = "\x07".repeat(3000);
    const result = await run(args, input + " c\n");
    assert.equal(result.exitCode, 0, result.stderr);
    if (args[0] === "-t") assert.equal(result.stdout, "\\x07".repeat(3000) + "  c\n");
    else assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: input, b: "c" }] });
  });
}

for (const cancelled of [false, true]) {
  test(`column bounds human escape scanning by ${cancelled ? "cancellation" : "work"}`, async () => {
    const controller = new AbortController(), reason = new Error("cancel control scanning");
    if (cancelled) registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
    const context = { args: [], signal: controller.signal } as unknown as CommandContext;
    const budget = new ColumnBudget(context, settings({ limits: { maxSteps: cancelled ? Infinity : 64 } }));
    await assert.rejects(Promise.resolve(cell("\x07".repeat(4096), budget)),
      cancelled ? error => error === reason : { message: "EFBIG: column work limit exceeded" });
  });
}

// util-linux 2.39.3 column.c uses only tab/space as default input delimiters;
// libsmartcols sends raw cell data to the JSON writer, which escapes controls.
for (const control of ["\r", "\v", "\f"]) {
  test(`column preserves embedded ${JSON.stringify(control)} in JSON fields`, async () => {
    const result = await run(["-J", "-N", "A,B,C"], `a${control}b c\n`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: `a${control}b`, b: "c", c: null }] });
    assert.equal(result.stdout.includes(control), false);
  });

  test(`column counts tab/space fields around ${JSON.stringify(control)}`, async () => {
    const result = await run(["-J", "-N", "A,B"], `  a${control}b\t c  \n`, {
      limits: { maxFields: 2, maxCells: 2 },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: `a${control}b`, b: "c" }] });
    const remainder = await run(["-J", "-N", "A", "-l", "1"], ` \t${control}a b\n`, {
      limits: { maxFields: 1, maxCells: 1 },
    });
    assert.equal(remainder.exitCode, 0, remainder.stderr);
    assert.deepEqual(JSON.parse(remainder.stdout), { table: [{ a: `${control}a b` }] });
  });

  test(`column splits explicit ${JSON.stringify(control)} separators`, async () => {
    const result = await run(["-J", "-N", "A,B,C", "-s", control], `a${control}b c\n`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: "a", b: "b c", c: null }] });
  });

  test(`column safely displays ${JSON.stringify(control)} inside a text field`, async () => {
    assert.deepEqual(await run(["-t"], `a${control}b c\n`), {
      exitCode: 0, stdout: `a\\x${control.charCodeAt(0).toString(16).padStart(2, "0")}b  c\n`, stderr: "",
    });
  });
}

test("column detects whitespace-only records separately from field delimiters", async () => {
  for (const keep of [false, true]) {
    const result = await run(["-J", "-N", "A", ...(keep ? ["-L"] : [])], "a\n \t\r\v\f\n");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { table: keep ? [{ a: "a" }, { a: null }] : [{ a: "a" }] });
  }
});

test("embedded controls retain record, row, field, cell, retention, width and work limits", async () => {
  for (const [limits, diagnostic] of [
    [{ maxRecordBytes: 4 }, "record"],
    [{ maxRows: 1 }, "rows limit"],
    [{ maxFields: 2 }, "fields per row"],
    [{ maxCells: 2 }, "cells limit"],
    [{ maxRetainedBytes: 1 }, "retention limit"],
    [{ maxWidth: 5 }, "display width"],
    [{ maxSteps: 1 }, "work limit"],
  ] as const) {
    const result = await run(["-t"], "a\rb c\nd e f\n", { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(result.stdout, "");
  }
});

test("column accounts JSON escape expansion before allocating the escaped cell", async t => {
  const text = "\v".repeat(32);
  const stringify = t.mock.method(JSON, "stringify");
  const context = {
    args: [], signal: new AbortController().signal,
    stdout: { async write() {} },
  } as unknown as CommandContext;
  const budget = new ColumnBudget(context, settings({ limits: { maxOutputBytes: 128 } }));
  await assert.rejects(jsonOutput([[{ text, width: 128 }]], ["A"], "table", budget), {
    message: "EFBIG: column output limit exceeded",
  });
  assert.equal(stringify.mock.calls.some(call => call.arguments[0] === text), false);
});

test("column admits exactly the escaped JSON output byte count", async () => {
  const args = ["-J", "-N", "A"];
  const input = 'é\r\v\f"\\😀\n';
  const full = await run(args, input);
  assert.equal(full.exitCode, 0, full.stderr);
  assert.deepEqual(JSON.parse(full.stdout), { table: [{ a: input.slice(0, -1) }] });
  const size = Buffer.byteLength(full.stdout);
  assert.deepEqual(await run(args, input, { limits: { maxOutputBytes: size } }), full);
  const bounded = await run(args, input, { limits: { maxOutputBytes: size - 1 } });
  assert.equal(bounded.exitCode, 1);
  assert.ok(bounded.stderr.includes("output limit"), bounded.stderr);
  assert.ok(Buffer.byteLength(bounded.stdout) < size);
});

for (const cancelled of [false, true]) {
  test(`column bounds JSON escape scanning by ${cancelled ? "cancellation" : "work"}`, async t => {
    const text = "\r".repeat(4096), controller = new AbortController();
    const reason = new Error("cancel JSON cell escaping");
    if (cancelled) registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
    const stringify = t.mock.method(JSON, "stringify");
    const context = {
      args: [], signal: controller.signal,
      stdout: { async write() {} },
    } as unknown as CommandContext;
    const budget = new ColumnBudget(context, settings({ limits: { maxSteps: cancelled ? Infinity : 64 } }));
    await assert.rejects(jsonOutput([[{ text, width: 16384 }]], ["A"], "table", budget),
      cancelled ? error => error === reason : { message: "EFBIG: column work limit exceeded" });
    assert.equal(stringify.mock.calls.some(call => call.arguments[0] === text), false);
  });
}
