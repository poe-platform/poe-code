import { expect, it } from "vitest";
import { editDocumentTables, readArchive, validateDocumentArchive, parseDocumentXml, DocumentBudget } from "./index.js";
import { mergedTableGrid } from "./table-merge.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
const wrapped = (text: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${cell(text)}</w:sdtContent></w:sdt>`;
const row = (cells: string, props = "") => `<w:tr>${props ? `<w:trPr>${props}</w:trPr>` : ""}${cells}</w:tr>`;
const table = (rows: string, width = "") => `<w:tbl><w:tblGrid>${`<w:gridCol${width}/>`.repeat(3)}</w:tblGrid>${rows}</w:tbl>`;

for (const strict of [false, true]) {
  for (const operation of ["tables.rows.add", "tables.rows.remove", "tables.columns.add", "tables.columns.remove"] as const) {
    for (const index of operation === "tables.columns.remove" ? [1, 3] : operation === "tables.columns.add" ? [1, 2, 3, 4] : [1, 2]) it(`edits admitted omitted slots and cell controls: ${operation}, strict=${strict}, index=${index}`, async () => {
      const body = table(row(wrapped("B"), '<w:gridBefore w:val="1"/><w:gridAfter w:val="1"/>') + row(cell("D") + cell("E") + cell("F")));
      const input = await textFixture(body, {}, strict), original = input.slice();
      expect(validateDocumentArchive(await readArchive(input, textContext)).valid).toBe(true);
      const chunks: Uint8Array[] = [];
      const result = await editDocumentTables(input, { operation, options: { table: 1, index, output: "-" } }, {
        ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
      });
      expect(result.changed).toBe(true);
      expect(result.changes).toHaveLength(1);
      expect(input).toEqual(original);
      const saved = await readArchive(Buffer.concat(chunks), textContext);
      expect(validateDocumentArchive(saved).valid).toBe(true);
      const root = parseDocumentXml(saved.members.find(p => p.name === "word/document.xml")!.bytes).root;
      const grid = mergedTableGrid(root.children[0]!.children.find(n => n.localName === "tbl")!, new DocumentBudget());
      expect(grid.rows).toHaveLength(operation === "tables.rows.add" ? 3 : operation === "tables.rows.remove" ? 1 : 2);
      expect(grid.columns).toHaveLength(operation === "tables.columns.add" ? 4 : operation === "tables.columns.remove" ? 2 : 3);
      if (operation.startsWith("tables.columns")) expect(grid.physical[0]).toHaveLength(operation === "tables.columns.add" && index === 2 ? 2 : 1);
      if (operation !== "tables.rows.remove") expect(new TextDecoder().decode(saved.members.find(p => p.name === "word/document.xml")!.bytes)).toContain("<w:sdtPr/>");
    });
  }
  it.each([1, 2, 3, 4])(`adds a column at cell-control boundaries, strict=${strict}, index=%s`, async index => {
    const input = await textFixture(table(row(wrapped("A") + wrapped("B") + wrapped("C"))), {}, strict);
    const chunks: Uint8Array[] = [];
    await editDocumentTables(input, { operation: "tables.columns.add", options: { table: 1, index, output: "-" } }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } } });
    expect(validateDocumentArchive(await readArchive(Buffer.concat(chunks), textContext)).valid).toBe(true);
  });
}

for (const operation of ["tables.rows.add", "tables.rows.remove", "tables.columns.add", "tables.columns.remove"] as const) {
  it(`edits repeating row controls: ${operation}`, async () => {
    const item = (text: string) => `<w:sdt><w:sdtPr><v:repeatingSectionItem/></w:sdtPr><w:sdtContent>${row(cell(text) + cell("B") + cell("C"))}</w:sdtContent></w:sdt>`;
    const input = await textFixture(table(`<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><v:repeatingSection/></w:sdtPr><w:sdtContent>${item("A")}${item("D")}</w:sdtContent></w:sdt>`));
    const chunks: Uint8Array[] = [];
    const result = await editDocumentTables(input, { operation, options: { table: 1, index: 1, output: "-" } }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } } });
    expect(result.changed).toBe(true);
    expect(validateDocumentArchive(await readArchive(Buffer.concat(chunks), textContext)).valid).toBe(true);
  });
}

it.each([1, 2, 3])("removes controlled cells and retires only their empty wrappers, column %s", async index => {
  const input = await textFixture(table(row(wrapped("A") + `<w:customXml><w:customXmlPr/>${wrapped("B")}</w:customXml>` + wrapped("C"))));
  const chunks: Uint8Array[] = [];
  await editDocumentTables(input, { operation: "tables.columns.remove", options: { table: 1, index, output: "-" } }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } } });
  const saved = await readArchive(Buffer.concat(chunks), textContext);
  expect(validateDocumentArchive(saved).valid).toBe(true);
  const bytes = saved.members.find(p => p.name === "word/document.xml")!.bytes;
  const root = parseDocumentXml(bytes).root;
  const grid = mergedTableGrid(root.children[0]!.children.find(n => n.localName === "tbl")!, new DocumentBudget());
  expect(grid.physical[0]).toHaveLength(2);
  const xml = new TextDecoder().decode(bytes);
  for (const [position, text] of ["A", "B", "C"].entries()) {
    if (position + 1 === index) expect(xml).not.toContain(paragraph(text));
    else expect(xml).toContain(wrapped(text));
  }
});
