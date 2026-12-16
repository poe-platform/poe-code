import { expect, it } from "vitest";
import { Volume } from "memfs";
import { editDocumentTables, type TableEditRequest } from "./table-edit.js";
import { getDocumentXml, inspectDocumentTable } from "./index.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

const cell = (body: string, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${body}</w:tc>`;
const table = (rows: string, columns = 2) => `<w:tbl><w:tblGrid>${'<w:gridCol w:w="1000"/>'.repeat(columns)}</w:tblGrid>${rows}</w:tbl>`;
async function edit(source: string | Uint8Array, request: TableEditRequest) {
  const input = typeof source === "string" ? await textFixture(source) : source;
  const before = input.slice(), volume = Volume.fromJSON({ "/out": "" });
  try {
    const result = await editDocumentTables(input, request, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
    expect(result.changed).toBe(true);
  } catch (error) { expect(volume.readFileSync("/out")).toHaveLength(0); throw error; }
  expect(input).toEqual(before);
  const output = new Uint8Array(volume.readFileSync("/out") as Buffer);
  const xml = new TextDecoder().decode(await getDocumentXml(output, textContext, { part: "/word/document.xml", raw: true }) as Uint8Array);
  return { output, xml, details: (await inspectDocumentTable(output, { table: 1 }, textContext)).item.details };
}
const merge: TableEditRequest = { operation: "tables.merge", options: { table: 1, from: "A1", to: "B1", join: "paragraphs", output: "-" } };
it.each(["sdt", "customXml"])("edits cells inside retained %s wrappers", async kind => {
  const body = cell(paragraph("Left")) + cell(paragraph("Right"));
  const wrapper = kind === "sdt" ? `<w:sdt><w:sdtPr/><w:sdtContent>${body}</w:sdtContent></w:sdt>` : `<w:customXml w:element="cells"><w:customXmlPr/>${body}</w:customXml>`;
  const source = table(`<w:tr>${wrapper}</w:tr>`);
  const set = await edit(source, { operation: "tables.set", options: { table: 1, cell: "B1", width: { value: 60, unit: "pt" }, output: "-" } });
  expect(set.details.cells.map(c => c.text)).toEqual(["Left", "Right"]);
  const result = await edit(set.output, merge);
  expect(result.details.cells).toMatchObject([{ columnSpan: 2, text: "Left\nRight" }]);
  expect(result.xml).toContain(kind === "sdt" ? '<w:sdtPr/><w:sdtContent>' : '<w:customXml w:element="cells"><w:customXmlPr/>');
});
it("splits legacy horizontal carriers once and keeps their content", async () => {
  const source = table(`<w:tr>${cell(paragraph("Left"), '<w:hMerge w:val="restart"/>')}${cell(paragraph("Right"), '<w:hMerge/>')}</w:tr>`);
  const result = await edit(source, { operation: "tables.split", options: { table: 1, cell: "A1", rows: 1, cols: 2, distribute: "paragraphs", output: "-" } });
  expect(result.details.cells.map(c => c.text)).toEqual(["Left", "Right"]);
  expect(result.xml).not.toContain("hMerge");
});
it("merges occupied slots while preserving omitted slots outside the rectangle", async () => {
  const result = await edit(table(`<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>${cell(paragraph("Left"))}${cell(paragraph("Right"))}</w:tr>`, 3), merge);
  expect(result.details.omitted).toEqual([{ row: 1, before: 0, after: 1 }]);
  expect(result.details.cells).toMatchObject([{ columnSpan: 2, text: "Left\nRight" }]);
});
it("retains bookmarks and complete complex fields through merge and split", async () => {
  const marked = '<w:p><w:bookmarkStart w:id="1" w:name="Kept"/><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r><w:bookmarkEnd w:id="1"/></w:p>';
  const result = await edit(table(`<w:tr>${cell(marked)}${cell(paragraph("Right"))}</w:tr>`), merge);
  const split = await edit(result.output, { operation: "tables.split", options: { table: 1, cell: "A1", rows: 1, cols: 2, distribute: "paragraphs", output: "-" } });
  expect(split.details.cells.map(c => c.text)).toEqual(["1", "Right"]);
  for (const xml of [result.xml, split.xml]) {
    expect(xml).toContain('<w:bookmarkStart w:id="1" w:name="Kept"/>');
    expect(xml.split('w:fldCharType="begin"')).toHaveLength(2);
    expect(xml).toContain('<w:bookmarkEnd w:id="1"/>');
  }
});
it("retains the boundary between separately controlled cells", async () => {
  const source = table(`<w:tr><w:sdt><w:sdtPr/><w:sdtContent>${cell(paragraph("Left"))}</w:sdtContent></w:sdt>${cell(paragraph("Right"))}</w:tr>`);
  await expect(edit(source, merge)).rejects.toMatchObject({ code: "unsupported-edit" });
});
it("rejects omitted slots inside a selected rectangle", async () => {
  const full = `<w:tr>${cell(paragraph("Left"))}${cell(paragraph("Right"))}</w:tr>`;
  const partial = `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell(paragraph("Middle"))}</w:tr>`;
  await expect(edit(table(full + partial + full), { operation: "tables.merge", options: { table: 1, from: "A1", to: "B3", join: "paragraphs", output: "-" } })).rejects.toMatchObject({ code: "missing-selection" });
});
it("combines legacy horizontal and vertical continuations without duplicating split cells", async () => {
  const source = table(["restart", "continue"].map((v, i) => `<w:tr>${cell(i ? '<w:p/>' : paragraph("Left"), `<w:hMerge w:val="restart"/><w:vMerge w:val="${v}"/>`)}${cell(i ? '<w:p/>' : paragraph("Right"), `<w:hMerge/><w:vMerge w:val="${v}"/>`)}</w:tr>`).join(""));
  const result = await edit(source, { operation: "tables.split", options: { table: 1, cell: "B2", rows: 2, cols: 2, distribute: "anchor", output: "-" } });
  expect(result.details.cells.map(c => c.text)).toEqual(["Left\nRight", "", "", ""]);
  expect(result.xml).not.toContain("hMerge");
  expect(result.xml).not.toContain("vMerge");
});
