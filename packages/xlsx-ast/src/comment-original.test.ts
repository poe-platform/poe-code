import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const original = (ref: string, font: string, text: string) => ({ namespace, name: "comment", attributes: { ref }, children: [
  { namespace, name: "text", children: [{ namespace, name: "r", children: [
    { namespace, name: "rPr", children: [{ namespace, name: "rFont", attributes: { val: font } }] }, { namespace, name: "t", text }
  ] }] }
] });
it.each(["2006", "2008"] as const)("retains first original comment formatting while respecting edits and authored markup (%s)", async edition => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [], unsupportedRecords: [
    { source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: { namespace, name: "Objects", children: [
      { namespace, name: "CellComment", attributes: { ObjectBound: "B2:C3", Author: "Ada", Text: "note" } },
      { namespace, name: "CellComment", attributes: { ObjectBound: "C3", Author: "Grace", Text: "edited" } },
      { namespace, name: "CellComment", attributes: { ObjectBound: "D4", Author: "Ada", Text: "note", TextFormat: "" } },
      { namespace, name: "CellComment", attributes: { Author: "Ada", Text: "default" } },
      { namespace, name: "CellComment", attributes: { ObjectBound: "E5", Text: "new" } }
    ] } },
    { source: "Gnumeric_Excel:xlsx", kind: "comments", disposition: "retained", data: { namespace, name: "comments", children: [
      { namespace, name: "commentList", children: [original("B2", "first:font", "note"), original("B2", "duplicate:font", "note"),
        original("C3", "edited:font", "note"), original("D4", "authored:font", "note"), original("A1", "default:font", "default")] }
    ] } }
  ] }] };
  const bytes = await createXlsxWriter(edition)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/comments1.xml"));
  expect(xml).toContain('val="first:font"'); expect(xml).toContain('val="default:font"');
  for (const font of ["duplicate:font", "edited:font", "authored:font"]) expect(xml).not.toContain(font);
  expect(xml).toContain('<authors><author>Ada</author><author>Grace</author></authors>');
  expect(xml).toContain('<comment ref="C3" authorId="1"><text><t>edited</t></text></comment>');
  const replay = await createXlsxWriter(edition)(await readXlsx(bytes, context), [], context);
  const restored = new TextDecoder().decode(readZipArchiveEntries(replay).get("xl/comments1.xml"));
  expect(restored).toContain('val="first:font"'); expect(restored).toContain('val="default:font"');
});
