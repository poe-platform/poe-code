import { expect, it, vi } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createHtmlWriter } from "./html.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100_000, outputBytes: 100_000, cells: 1000, sheets: 1, operations: 1 }
};
const write = createHtmlWriter({ header: "fragment" });
const book: Workbook = { sheets: [{ id: "sheet", name: "<&é😀", cells: Array.from({ length: 250 }, (_, column) => ({
  row: 0, column, value: { kind: "string", value: '<&"é😀\r\n' }
})) }] };
const cell = '<td  valign="bottom"  align="left"  style=" font-size:10pt;">&lt;&amp;&quot;&#233;&#128512;<br>\r\n</td>\n';
const expected = '<p></p><table cellspacing="0" cellpadding="3">\n<caption>&lt;&amp;&#233;&#128512;</caption>\n<tr>\n'
  + cell.repeat(250) + '</tr>\n</table>\n';

it("bounds fragment arrays while preserving exact escaped bytes across multiple batches", async () => {
  const join = Array.prototype.join;
  let largestJoin = 0;
  const spy = vi.spyOn(Array.prototype, "join").mockImplementation(function (this: unknown[], separator?: string) {
    largestJoin = Math.max(largestJoin, this.length);
    return join.call(this, separator);
  });
  let output: Uint8Array;
  try { output = await write(book, [], context); }
  finally { spy.mockRestore(); }
  expect(output).toEqual(new TextEncoder().encode(expected));
  expect(largestJoin).toBeLessThanOrEqual(1024);
});

it.each([0, 100, 15_000, expected.length - 1])("enforces the output limit at %i bytes before flushing", async outputBytes => {
  await expect(write(book, [], { ...context, limits: { ...context.limits, outputBytes } }))
    .rejects.toThrow("ssconvert HTML output bytes limit exceeded");
});

it("accepts the exact output byte limit", async () => {
  expect(await write(book, [], { ...context, limits: { ...context.limits, outputBytes: expected.length } }))
    .toEqual(new TextEncoder().encode(expected));
});

it("preserves empty fragments and the final partial batch", async () => {
  expect(await write({ sheets: [] }, [], { ...context, limits: { ...context.limits, outputBytes: 0 } }))
    .toEqual(new Uint8Array());
  const merged: Workbook = { sheets: [{ id: "sheet", name: "merge", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "é😀" } }
  ], merges: [{ startRow: 0, startColumn: 0, endRow: 1, endColumn: 1 }] }] };
  expect(new TextDecoder().decode(await write(merged, [], context))).toBe(
    '<p></p><table cellspacing="0" cellpadding="3">\n<caption>merge</caption>\n<tr>\n'
    + '<td colspan="2" rowspan="2"  valign="bottom"  align="left"  style=" font-size:10pt;">&#233;&#128512;</td>\n'
    + '</tr>\n<tr>\n</tr>\n</table>\n'
  );
});
