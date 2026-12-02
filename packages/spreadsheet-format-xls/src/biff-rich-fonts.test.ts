import { expect, test } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readBiff, createBiffWriter } from "./biff.js";
import { BiffOutput, words } from "./biff-write-binary.js";
import { biffNode } from "./biff-metadata.js";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function richLabel(fontIndex: number) {
  const out = new BiffOutput(context, 8224);
  out.record(0x809, words(0x600, 0x10));
  out.record(0x31, Uint8Array.from([...words(240, 10, 10, 700, 1), 2, 0, 0, 0, 5, 0, ...new TextEncoder().encode("Arial")]));
  out.record(0x204, Uint8Array.from([...words(0, 0, 0, 3), 8, ...words(1), 97, 98, 99, ...words(0, fontIndex)]));
  out.record(10);
  return out.finish();
}
test("resolves BIFF LABEL run fonts to portable attributes", async () => {
  const cell = (await readBiff(richLabel(0), context)).sheets[0]!.cells[0]!;
  expect(cell.richText).toEqual([{ start: 0, end: 3, attributes: {
    family: "Arial", size: 12288, bold: 1, italic: 1, strikethrough: 1,
    underline: "double", superscript: 1, color: "ffx00x00"
  } }]);
});
test("rejects unresolved rich text fonts", async () => {
  await expect(readBiff(richLabel(2), context)).rejects.toThrow("invalid rich string font index");
});
for (const bold of [0, 1]) test(`preserves uniform cell font (${bold}) without adding runs`, async () => {
  const bytes = await createBiffWriter(8)({ sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0,
    value: { kind: "string", value: "uniform" }, style: { gnumeric: biffNode("Style", {}, "", [biffNode("Font", { Bold: bold, Unit: 12 }, "Arial")]) }
  }] }] }, [], context);
  const cell = (await readBiff(bytes, context)).sheets[0]!.cells[0]!;
  expect(cell.richText).toBeUndefined();
  expect(metadataNode(cell.style!.gnumeric)!.children.find(child => child.name === "Font")!.attributes.Bold).toBe(String(bold));
});
