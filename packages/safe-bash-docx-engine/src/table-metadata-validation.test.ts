import { expect, it } from "vitest";
import { readArchive, validateDocumentArchive } from "./index.js";
import { validateDocument } from "./inspection.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";

const properties = "<w:tblPr/>";
const grid = "<w:tblGrid><w:gridCol/></w:tblGrid>";
const row = "<w:tr><w:tc><w:p/></w:tc></w:tr>";
const table = (content: string) => `<w:tbl>${content}</w:tbl>`;
const markers = '<w:bookmarkStart w:id="7" w:name="Table"/><w:bookmarkEnd w:id="7"/>';
const alternate = (active: string, inactive: string) => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="w">${active}</mc:Choice><mc:Fallback>${inactive}</mc:Fallback></mc:AlternateContent>`;
const invalid = [
  ["metadata after rows", row + properties + grid],
  ["grid after rows", properties + row + grid],
  ["properties after grid", grid + properties + row],
  ["duplicate properties", properties + properties + grid + row],
  ["duplicate grid", properties + grid + grid + row],
  ["range between metadata", properties + markers + grid + row],
  ["controlled row before metadata", `<w:sdt><w:sdtPr/><w:sdtContent>${row}</w:sdtContent></w:sdt>${properties}${grid}`],
  ["active metadata after row", properties + alternate(row + grid, grid + row)],
  ["fallback metadata after row", properties + alternate(grid + row, row + grid).replace('Requires="w"', 'xmlns:x="urn:unsupported" Requires="x"')],
  ["processed metadata after row", `<x:wrapper xmlns:x="urn:ignored" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" mc:ProcessContent="x:wrapper">${row}${properties}${grid}</x:wrapper>`]
];

for (const strict of [false, true]) it.each(invalid)("rejects %s with a table location, strict=" + strict, async (_name, content) => {
  const report = validateDocumentArchive(await readArchive(await textFixture(table(content!), {}, strict), textContext));
  expect(report.valid).toBe(false);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "table-order", part: "/word/document.xml", location: expect.stringContaining("/tbl[") }));
});

for (const strict of [false, true]) for (const role of ["header", "footer", "footnotes", "endnotes", "comments"]) {
  it(`rejects nested table metadata in ${role}, strict=${strict}`, async () => {
    const nested = table(grid + properties + row);
    const content = table(properties + grid + `<w:tr><w:tc>${nested}<w:p/></w:tc></w:tr>`);
    const root = role === "header" ? "hdr" : role === "footer" ? "ftr" : role;
    const child = role === "footnotes" ? "footnote" : role === "endnotes" ? "endnote" : role === "comments" ? "comment" : undefined;
    const body = child ? `<w:${child} w:id="1">${content}</w:${child}>` : content;
    const bytes = await textFixture("<w:p/>", { story: { kind: role, xml: `<w:${root} xmlns:w="${w}">${body}</w:${root}>` } }, strict);
    const report = validateDocumentArchive(await readArchive(bytes, textContext));
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "table-order", part: "/word/story.xml", location: expect.stringContaining("/tc[") }));
  });
}

it.each([
  properties + grid,
  markers + properties + grid + row,
  properties + grid + markers + row,
  alternate(properties + grid, row + properties + grid) + row,
  `<x:metadata xmlns:x="urn:ignored" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x"/>${properties}${grid}${row}`,
  properties + grid + `<w:tr><w:tc>${table(properties + grid + row)}<w:p/></w:tc></w:tr>`
])("accepts schema-ordered metadata and optional descendants: %s", async content => {
  const report = validateDocumentArchive(await readArchive(await textFixture(table(content)), textContext));
  expect(report.diagnostics).toEqual([]);
  expect(report.valid).toBe(true);
});

it.each(["bookmark", "commentRange", "moveFromRange", "moveToRange", "customXmlInsRange", "customXmlDelRange", "customXmlMoveFromRange", "customXmlMoveToRange"])("accepts leading %s markers", async name => {
  const start = name === "bookmark" ? "bookmarkStart" : name + "Start";
  const end = name === "bookmark" ? "bookmarkEnd" : name + "End";
  const range = `<w:${start} w:id="1" w:name="Table"/><w:${end} w:id="1"/>`;
  const stories = name === "commentRange" ? { comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="1" w:author="Editor"><w:p/></w:comment></w:comments>` } } : {};
  const report = validateDocumentArchive(await readArchive(await textFixture(table(range + properties + grid + row), stories), textContext));
  expect(report.diagnostics).toEqual([]);
});

it("reports the core-v1 compatibility allowance for absent tblPr without claiming schema validity", async () => {
  const bytes = await textFixture(table(grid + row));
  const report = validateDocumentArchive(await readArchive(bytes, textContext));
  expect(report.valid).toBe(true);
  expect(report.warnings).toContain("core-v1 accepts missing tblPr for compatibility; Strict and Transitional schemas require exactly one tblPr before tblGrid.");
  expect((await validateDocument(bytes, textContext)).warnings).toContain(report.warnings[2]);
});

it("still requires exactly one grid", async () => {
  const report = validateDocumentArchive(await readArchive(await textFixture(table(properties + row)), textContext));
  expect(report.valid).toBe(false);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: "table-grid" }));
});
