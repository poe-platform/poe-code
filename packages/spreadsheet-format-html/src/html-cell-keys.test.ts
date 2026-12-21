import { expect, it, vi } from "vitest";
import { MAX_SHEET_SIZE, type Cell, type ImportedValue, type Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createHtmlWriter } from "./html.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100_000, outputBytes: 100_000, cells: 100, sheets: 1, operations: 1 }
};
const write = createHtmlWriter({ header: "fragment" });
const cell = (row: number, column: number, value: string): Cell => ({ row, column, value: { kind: "string", value } });
const workbook = (cells: Cell[]): Workbook => ({ sheets: [{ id: "s", name: "Sheet", cells }] });

it("avoids string allocations for supported cell positions", async () => {
  const cells = [cell(0, 0, "first"), cell(1, MAX_SHEET_SIZE.columns - 1, "last")];
  const keys: unknown[] = [];
  const set = Map.prototype.set;
  const spy = vi.spyOn(Map.prototype, "set").mockImplementation(function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (cells.includes(value as Cell)) keys.push(key);
    return set.call(this, key, value);
  });
  try {
    await expect(write(workbook(cells), [], { ...context, limits: { ...context.limits, workbookNodes: 1 } }))
      .rejects.toThrow("export nodes limit exceeded");
  } finally { spy.mockRestore(); }
  expect(keys).toEqual([0, 2 * MAX_SHEET_SIZE.columns - 1]);
});

it("preserves sparse reversed input and the last cell at a duplicate position", async () => {
  const cells = [cell(1, 2, "old"), cell(0, 0, "first"), cell(1, 2, "last")];
  const original = [...cells];
  const output = new TextDecoder().decode(await write(workbook(cells), [], context));
  expect(output).toBe('<p></p><table cellspacing="0" cellpadding="3">\n<caption>Sheet</caption>\n<tr>\n'
    + '<td  valign="bottom"  align="left"  style=" font-size:10pt;">first</td>\n'
    + '<td  style=""></td>\n'.repeat(2) + '</tr>\n<tr>\n'
    + '<td  style=""></td>\n'.repeat(2)
    + '<td  valign="bottom"  align="left"  style=" font-size:10pt;">last</td>\n</tr>\n</table>\n');
  expect(cells).toEqual(original);
});

it.each([
  [MAX_SHEET_SIZE.rows - 1, MAX_SHEET_SIZE.columns - 1],
  [MAX_SHEET_SIZE.rows, MAX_SHEET_SIZE.columns],
  [-1, -1], [0.5, 0.5]
])("retains values at boundary or fallback coordinates (%s, %s)", async (row, column) => {
  const output = new TextDecoder().decode(await write(workbook([cell(row, column, "boundary")]), [], context));
  expect(output).toContain('>boundary</td>');
});

it.each([
  [0, MAX_SHEET_SIZE.columns, 1, 0],
  [1, -1, 0, MAX_SHEET_SIZE.columns - 1],
  [0.5, 0, 0, MAX_SHEET_SIZE.columns / 2],
  [Number.NaN, 0, 0, 0], [Infinity, 0, 0, 0]
])("does not let an unsupported blank cell overwrite a valid cell (%s, %s)", async (row, column, validRow, validColumn) => {
  const output = new TextDecoder().decode(await write(workbook([
    cell(validRow, validColumn, "retained"), { row, column, value: { kind: "blank" } }
  ]), [], context));
  expect(output).toContain('>retained</td>');
});

it("uses the blank merged endpoint's own bottom and right borders", async () => {
  const node = (name: string, attributes: Record<string, string> = {}, children: ImportedValue[] = []): ImportedValue => ({
    name, namespace: "", text: "", attributes: Object.entries(attributes).map(([name, value]) => ({ name, namespace: "", value })), children
  });
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 1, column: 1, value: { kind: "blank" }, style: { gnumeric: node("Style", {}, [node("StyleBorder", {}, [
      node("Bottom", { Style: "2", Color: "ffff:0:0" }), node("Right", { Style: "3", Color: "0:0:ffff" })
    ])]) } }, cell(0, 0, "merged")
  ], merges: [{ startRow: 0, startColumn: 0, endRow: 1, endColumn: 1 }] }] };
  const output = new TextDecoder().decode(await write(book, [], context));
  expect(output).toContain('colspan="2" rowspan="2"');
  expect(output).toContain('border-bottom:medium solid #FF0000; border-right:thin dashed #0000FF;');
  expect(output).toContain('>merged</td>');
});

it("keeps cell admission checks before duplicate replacement", async () => {
  await expect(write(workbook([cell(0, 0, "old"), cell(0, 0, "new")]), [], {
    ...context, limits: { ...context.limits, cells: 1 }
  })).rejects.toThrow("cells limit exceeded");
});

it.each([
  { workbookWork: 1 }, { workbookNodes: 0 }, { outputBytes: 0 }
])("preserves resource limits %j", async limits => {
  await expect(write(workbook([cell(0, 0, "value")]), [], { ...context, limits: { ...context.limits, ...limits } }))
    .rejects.toThrow("limit exceeded");
});

it("observes cancellation while indexing cells", async () => {
  const controller = new AbortController();
  const cells = [cell(0, 0, "first"), {
    get row() { controller.abort(new Error("stop indexing")); return 1; },
    column: 0, value: { kind: "blank" as const }
  }, cell(2, 0, "last")];
  await expect(write(workbook(cells), [], { ...context, signal: controller.signal })).rejects.toThrow("stop indexing");
});
