import { expect, it } from "vitest";
import { Volume } from "memfs";
import { editDocumentTables, parseDocumentXml, readArchive, validateDocumentArchive } from "./index.js";
import { paragraph, textContext, textFixture } from "../tests/fixtures/text.js";

const cell = (text: string, properties = "") => `<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/><w:shd w:fill="ABCDEF"/>${properties}</w:tcPr>${paragraph(text)}</w:tc>`;
const rows = `<w:tr>${cell("A")}${cell("B")}</w:tr><w:tr>${cell("C")}${cell("D")}</w:tr>`;
const table = (first: string, content = rows) => `<w:tbl><w:tblPr><!--retain--><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${first}<w:gridCol w:w="1440"/></w:tblGrid>${content}</w:tbl>`;

for (const first of ['<w:gridCol/>', '<w:gridCol w:w="0"/>', '<w:gridCol w:w="4428"/>']) {
  it.each([undefined, 2])(`inserts an explicit column preserving ${first}, index=%s`, async index => {
    const input = await textFixture(paragraph("Before") + table(first) + paragraph("After")), original = input.slice();
    const volume = Volume.fromJSON({ "/out": "" });
    await editDocumentTables(input, { operation: "tables.columns.add", options: { table: 1, width: { value: 1, unit: "in" }, index, output: "-" } }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } }
    });
    const before = await readArchive(input, textContext), after = await readArchive(new Uint8Array(volume.readFileSync("/out") as Buffer), textContext);
    expect(validateDocumentArchive(after).valid).toBe(true);
    expect(input).toEqual(original);
    for (const part of before.members) if (part.name !== "word/document.xml") expect(after.members.find(p => p.name === part.name)!.bytes).toEqual(part.bytes);
    const bytes = after.members.find(p => p.name === "word/document.xml")!.bytes, xml = new TextDecoder().decode(bytes);
    for (const retained of [first, '<w:gridCol w:w="1440"/>', '<!--retain-->', paragraph("Before"), paragraph("After"), ...["A", "B", "C", "D"].map(text => cell(text))]) expect(xml).toContain(retained);
    const node = parseDocumentXml(bytes).root.children[0]!.children.find(n => n.localName === "tbl")!;
    expect(node.children.find(n => n.localName === "tblGrid")!.children).toHaveLength(3);
    const savedRows = node.children.filter(n => n.localName === "tr");
    expect(savedRows).toHaveLength(2);
    for (const row of savedRows) {
      const cells = row.children.filter(n => n.localName === "tc");
      expect(cells).toHaveLength(3);
      const added = cells[(index ?? 3) - 1]!;
      const width = added.children.find(n => n.localName === "tcPr")!.children.find(n => n.localName === "tcW")!;
      expect(width.attributes.find(a => a.localName === "w")?.value).toBe("1440");
      expect(width.attributes.find(a => a.localName === "type")?.value).toBe("dxa");
      expect(added.children.filter(n => n.localName === "p")).toMatchObject([{ children: [] }]);
    }
  });
}

it.each([
  { name: "row insertion without saved widths", body: table('<w:gridCol/>'), operation: "tables.rows.add" as const },
  { name: "inferred column width", body: table('<w:gridCol/>'), explicitWidth: false },
  { name: "negative saved width", body: table('<w:gridCol w:w="-1"/>') },
  { name: "malformed saved width", body: table('<w:gridCol w:w="bad"/>') },
  { name: "fractional saved width", body: table('<w:gridCol w:w="1.5"/>') },
  { name: "empty saved width", body: table('<w:gridCol w:w=""/>') },
  { name: "merged columns", body: table('<w:gridCol/>', `<w:tr>${cell("Merged", '<w:gridSpan w:val="2"/>')}</w:tr>`) },
  { name: "merged rows", body: table('<w:gridCol/>', `<w:tr>${cell("A", '<w:vMerge w:val="restart"/>')}${cell("B")}</w:tr><w:tr>${cell("", '<w:vMerge/>')}${cell("D")}</w:tr>`) },
  { name: "omitted slots", body: table('<w:gridCol/>', `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell("B")}</w:tr>`) },
  { name: "inconsistent grid", code: "invalid-package", body: table('<w:gridCol/>', `<w:tr>${cell("A")}</w:tr>`) },
  { name: "invalid grid children", body: table('<w:gridCol/><w:unexpected/>') }
])("rejects $name without publication", async ({ body, operation = "tables.columns.add" as const, explicitWidth = true, code = "unsupported-edit" }) => {
  const input = await textFixture(body), original = input.slice(), volume = Volume.fromJSON({ "/out": "unchanged" });
  await expect(editDocumentTables(input, { operation, options: { table: 1, width: explicitWidth ? { value: 1, unit: "in" } : undefined, output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } }
  })).rejects.toMatchObject({ code });
  expect(volume.readFileSync("/out", "utf8")).toBe("unchanged");
  expect(input).toEqual(original);
});
