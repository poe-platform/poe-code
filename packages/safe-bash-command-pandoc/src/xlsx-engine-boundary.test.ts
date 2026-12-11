import { expect, it } from "vitest";
import { utils, write } from "@e965/xlsx";
import { readDocument } from "./index.js";

// This package installs no ssconvert command; an accidental import fails resolution.

it("reads and recalculates XLSX through the independent spreadsheet engines", async () => {
  const workbook = utils.book_new();
  const sheet = utils.aoa_to_sheet([["Value"], [4]]);
  sheet.A2 = { t: "n", f: "2+2" };
  utils.book_append_sheet(workbook, sheet, "Results");
  const bytes = new Uint8Array(write(workbook, { type: "array", bookType: "xlsx" }));
  const result = await readDocument({ bytes }, { from: "xlsx" }, { yield: async () => {} });
  expect(JSON.stringify(result.blocks)).toContain('"c":"4"');
});
