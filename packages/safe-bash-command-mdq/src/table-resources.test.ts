import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import type { CommandContext } from "safe-bash-contracts/command";
import { toByteSource } from "safe-bash-contracts/io";
import { mdq } from "./index.js";
import { admitLimits, MdqBudget } from "./budget.js";
import { node, parseDocument } from "./document.js";
import { parseQuery, select } from "./query.js";

function fixture(args: string[] = [], input = "") {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [], caller = new AbortController();
  const context: CommandContext = {
    command: "mdq", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: caller.signal,
    stdin: toByteSource(new TextEncoder().encode(input)),
    stdout: { async write(bytes) { output.push(Uint8Array.from(bytes)); } },
    stderr: { async write(bytes) { errors.push(Uint8Array.from(bytes)); } }
  };
  return { context, caller, text: () => Buffer.concat(output).toString(), error: () => Buffer.concat(errors).toString() };
}

const shortTable = "| A | B | C | D |\n| - | - | - | - |\n| x |\n| y |\n";
test("mdq selects a GFM table immediately after paragraph text", async () => {
  const f = fixture(["-o", "json", ":-: * :-: *"], "intro\ncontinued\n| A | B |\n| --- | --- |\n| x | y |\n");
  const result = await mdq(f.context);
  assert.equal(result.exitCode, 0, f.error());
  assert.deepEqual(JSON.parse(f.text()).items, [{ table: {
    alignments: ["none", "none"], rows: [["A", "B"], ["x", "y"]]
  } }]);
});

for (const quiet of [false, true]) for (const tableCells of [6, 11, 12]) {
  test(`mdq admits normalized table cells at ${tableCells}, quiet=${quiet}`, async () => {
    const f = fixture(["-o", "json", ...(quiet ? ["-q"] : []), ":-: * :-: *"], shortTable);
    const result = await mdq(f.context, { limits: { tableCells } });
    assert.equal(result.exitCode, tableCells < 12 ? 1 : 0);
    if (tableCells < 12) {
      assert.equal(f.error(), "mdq: tableCells limit exceeded\n");
      assert.equal(f.text(), "");
    } else {
      assert.equal(result.accounting.tableCells, 12);
      assert.equal(f.error(), "");
      if (quiet) assert.equal(f.text(), "");
      else assert.deepEqual(JSON.parse(f.text()).items[0].table.rows, [["A", "B", "C", "D"], ["x", "", "", ""], ["y", "", "", ""]]);
    }
  });
}

test("mdq rectangular tables do not charge existing cells again", async () => {
  const f = fixture(["-o", "json", ":-: * :-: * | :-: * :-: *"], "| A | B |\n| - | - |\n| x | y |\n");
  const result = await mdq(f.context, { limits: { tableCells: 4 } });
  assert.equal(result.exitCode, 0, f.error());
  assert.equal(result.accounting.tableCells, 4);
  assert.deepEqual(JSON.parse(f.text()).items[0].table.rows, [["A", "B"], ["x", "y"]]);
});

test("mdq single-column selection still admits normalized cells before filtering", async () => {
  for (const tableCells of [11, 12]) {
    const f = fixture(["-o", "json", ":-: B :-: *"], shortTable);
    const result = await mdq(f.context, { limits: { tableCells } });
    assert.equal(result.exitCode, tableCells < 12 ? 1 : 0, f.error());
    if (tableCells < 12) assert.equal(f.text(), "");
    else {
      assert.equal(result.accounting.tableCells, 12);
      assert.deepEqual(JSON.parse(f.text()).items[0].table.rows, [["B"], [""], [""]]);
    }
  }
});

for (const resource of ["tableCells", "retainedBytes", "work"] as const) {
  test(`mdq table normalization admits ${resource} before growing a row`, async () => {
    const f = fixture(), parsed = new MdqBudget(f.context, admitLimits());
    const doc = await parseDocument(shortTable, parsed), selectors = parseQuery(":-: * :-: *", parsed);
    // Admit traversal and width scanning, but no generated cell.
    const limit = (parsed.counts[resource] ?? 0) + (resource === "work" ? 3 + doc.roots[0]!.rows!.length : 0);
    const budget = new MdqBudget(f.context, admitLimits({ [resource]: limit }));
    Object.assign(budget.counts, parsed.counts);
    await assert.rejects(select(doc, selectors, budget), { message: `mdq: ${resource} limit exceeded\n` });
    assert.deepEqual(doc.roots[0]!.rows!.map(row => row.length), [4, 1, 1]);
  });
}

test("mdq table normalization yields to cancellation before completing expansion", async () => {
  const f = fixture(), budget = new MdqBudget(f.context, admitLimits());
  const table = node("table", { rows: [Array.from({ length: 2000 }, () => []), []], alignments: [] });
  const selectors = parseQuery(":-: * :-: *", budget), reason = new Error("normalization cancelled");
  const execution = select({ roots: [table], footnotes: new Map() }, selectors, budget);
  const cancelled = setImmediate().then(() => f.caller.abort(reason));
  await assert.rejects(execution, error => error === reason); await cancelled;
  assert.ok(table.rows![1]!.length < 2000, "cancellation must interrupt cell allocation");
});

test("mdq retains normalized cells and filtered row storage within the byte budget", async () => {
  for (const short of [false, true]) {
    let required = 0;
    for (const retainedBytes of [Infinity, "below", "exact"] as const) {
      const limit = retainedBytes === "below" ? required - 1 : retainedBytes === "exact" ? required : retainedBytes;
      const f = fixture(), budget = new MdqBudget(f.context, admitLimits({ retainedBytes: limit }));
      const table = node("table", { rows: [[[], []], short ? [[]] : [[], []]], alignments: ["none", "none"] });
      const execution = select({ roots: [table], footnotes: new Map() }, parseQuery(":-: * :-: *", budget), budget);
      if (retainedBytes === "below") await assert.rejects(execution, { message: "mdq: retainedBytes limit exceeded\n" });
      else {
        assert.deepEqual((await execution)[0]!.rows, [[[], []], [[], []]]);
        required = budget.counts.retainedBytes!;
        assert.ok(required > 0, "even rectangular selection creates retained row arrays");
      }
    }
  }
});
