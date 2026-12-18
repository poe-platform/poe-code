import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";
import { ColumnBudget } from "./internal.js";
import { settings } from "./options.js";
import { jsonOutput } from "./table.js";

async function run(args: readonly string[], input: string, options: ColumnCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await createColumnCommand(options).execute({
      command: "column", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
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
