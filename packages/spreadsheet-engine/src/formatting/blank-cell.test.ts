import { expect, it } from "vitest";
import { renderCellText } from "./cell-text.js";
import { createFormattingCapability } from "../formatting.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

for (const mode of ["preserve", "automatic", "raw"] as const) {
  for (const format of ["@", "0.00", "General"]) {
    it(`keeps blank cells empty with ${format} in ${mode} mode`, async () => {
      const cell = { row: 0, column: 0, value: { kind: "blank" as const }, format };
      expect(await renderCellText(cell, { sheets: [] }, context, mode)).toBe("");
      expect(cell.value).toEqual({ kind: "blank" });
      expect(cell.format).toBe(format);
    });
  }
}

it("preserves empty strings, numeric zero and cached formula results", async () => {
  for (const value of [{ kind: "string", value: "" }, { kind: "number", value: 0 }] as const) {
    const cell = { row: 0, column: 0, value, format: "@" };
    expect(await renderCellText(cell, { sheets: [] }, context, "preserve")).toBe(String(value.value));
    expect(await renderCellText({ ...cell, value: { kind: "blank" }, cachedResult: value }, { sheets: [] }, context, "preserve")).toBe(String(value.value));
  }
});

it("retains TEXT's deliberate blank-to-number coercion", () => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "blank" } },
    { row: 0, column: 1, value: { kind: "blank" }, formula: '=TEXT(A1,"0.00")' }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[1]!.value).toEqual({ kind: "string", value: "0.00" });
});

it("admits patterns by UTF8 bytes rather than UTF16 units", async () => {
  await expect(createFormattingCapability().format({ kind: "number", value: 12 }, '"€€"0', {
    ...context, limits: { ...context.limits, workbookTextBytes: 6 }
  })).rejects.toThrow("pattern limit");
});

it("checks injected capability output by UTF8 bytes", async () => {
  await expect(renderCellText({ row: 0, column: 0, value: { kind: "number", value: 12 }, format: "0" }, { sheets: [] }, {
    ...context, limits: { ...context.limits, outputBytes: 2 }, formatting: { async format() { return "€"; } }
  }, "preserve")).rejects.toThrow("text limit");
});

it("retains exact cancellation reason after an injected formatter resolves", async () => {
  const controller = new AbortController(), reason = { cancelled: true };
  await expect(renderCellText({ row: 0, column: 0, value: { kind: "number", value: 12 }, format: "0" }, { sheets: [] }, {
    ...context, signal: controller.signal, formatting: { async format() { controller.abort(reason); return "12"; } }
  }, "preserve")).rejects.toBe(reason);
});
