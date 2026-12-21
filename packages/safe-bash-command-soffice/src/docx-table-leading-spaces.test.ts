import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import samples from "./fixtures/docx-table-leading-spaces.json" with {type: "json"};

// Actual Matbee converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Recorded XML and glyphs; no runtime oracle.
// The other ZIP members are identical to this existing table fixture.
const parts = Object.fromEntries(readZipArchiveEntries(await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url))));
const encode = (text: string) => new TextEncoder().encode(text);
const source = (xml: string) => createStoredZipArchive({...parts, "word/document.xml": encode(xml)});
async function convert(input: Uint8Array, sync = true) {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let bytes: Uint8Array;
  if (sync) {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(value) {assert.fail(new TextDecoder().decode(value));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
for (const sync of [true, false]) for (const sample of samples)
it(`imports recorded table XML spaces: ${sample.id} (sync=${sync})`, async () => {
  const actual = await convert(source(sample.xml), sync);
  assert.equal(actual.paths.length, 0);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), sample.lines.map(line => line.text).join(""));
  let index = 0;
  for (const line of sample.lines) for (const x of line.x) {
    const glyph = actual.glyphs[index++]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.025, `${glyph.unicode}: ${glyph.matrix[4]} != ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.001);
    assert.equal(glyph.fontName.split("+").at(-1), line.font);
    assert.equal(glyph.fontSize, line.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

const run = (text: string, attrs = "", properties = "") => `<w:r ${attrs}><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>${properties}</w:rPr>${text}</w:r>`;
const text = (value: string, attrs = "") => `<w:t ${attrs}>${value}</w:t>`;
const table = (content: string, attrs = "") => `<w:tbl ${attrs}><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
const document = (content: string) => source(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content}<w:p>${run(text("Following"))}</w:p></w:body></w:document>`);
const preserve = 'xml:space="preserve"', reset = 'xml:space="default"';
for (const [name, content, expected] of [
  ["row inheritance", `<w:tr ${preserve}><w:tc><w:p>${run(text("  HH"))}</w:p></w:tc></w:tr>`, `<w:tr><w:tc><w:p>${run(text("  HH", preserve))}</w:p></w:tc></w:tr>`],
  ["hyperlink inheritance and sibling reset", `<w:p><w:hyperlink ${preserve}>${run(text("  HH"))}</w:hyperlink>${run(text(" Z "))}</w:p>`, `<w:p>${run(text("  HH", preserve))}${run(text("Z"))}</w:p>`],
  ["hyperlink default override", `<w:p ${preserve}><w:hyperlink ${reset}>${run(text("  HH "))}${run(text(" X ", preserve))}</w:hyperlink>${run(text(" Y"))}</w:p>`, `<w:p>${run(text("HH"))}${run(text(" X ", preserve))}${run(text(" Y", preserve))}</w:p>`],
  ["nested table default override", table(`<w:p>${run(text("  HH "))}</w:p>`, reset), table(`<w:p>${run(text("HH"))}</w:p>`)],
  ["nested table preserve override", table(`<w:p>${run(text("  HH"))}</w:p>`, preserve), table(`<w:p>${run(text("  HH", preserve))}</w:p>`)],
  ["default boundaries before spans", `<w:p>${run(text(" \t A \n "), reset, '<w:color w:val="FF0000"/>')}${run(text(" B ", preserve), "", '<w:b/>')}${run(text(" \r C "), reset, '<w:i/>')}</w:p><w:p>${run(text("  D", preserve))}</w:p>`, `<w:p>${run(text("A"), "", '<w:color w:val="FF0000"/>')}${run(text(" B ", preserve), "", '<w:b/>')}${run(text("C"), "", '<w:i/>')}</w:p><w:p>${run(text("  D", preserve))}</w:p>`],
  ["tabs and line breaks", `<w:p>${run(text("  A", preserve) + '<w:tab/>' + text(" B ", reset) + '<w:br/>' + text(" &#160;C", preserve) + '<w:cr/>' + text(" D ", reset))}</w:p>`, `<w:p>${run(text("  A", preserve) + '<w:tab/>' + text("B") + '<w:br/>' + text(" &#160;C", preserve) + '<w:cr/>' + text("D"))}</w:p>`],
  ["space-only styled prefix", `<w:p>${run(text("  "), preserve, '<w:color w:val="FF0000"/>')}${run(text(" HH "), reset, '<w:b/>')}</w:p>`, `<w:p>${run(text("  ", preserve), "", '<w:color w:val="FF0000"/>')}${run(text("HH"), "", '<w:b/>')}</w:p>`],
  ["unrelated space attribute", `<w:p ${reset}>${run(text(" HH ", 'w:space="preserve"'))}</w:p>`, `<w:p>${run(text("HH"))}</w:p>`]
] as const) it(`keeps table text ownership through ${name}`, async () => {
  const wrap = (value: string) => name === "row inheritance" ? `<w:tbl>${value}</w:tbl>` : table(value, name === "nested table default override" ? preserve : "");
  assert.deepEqual(await convert(document(wrap(content))), await convert(document(wrap(expected))));
});

it("retains source XML ownership when horizontal merging moves a paragraph", async () => {
  const merged = (first: string, second: string, value: string) => `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc ${first}><w:tcPr><w:hMerge w:val="restart"/></w:tcPr><w:p>${run(text("First"))}</w:p></w:tc><w:tc ${second}><w:tcPr><w:hMerge/></w:tcPr><w:p>${run(value)}</w:p></w:tc></w:tr></w:tbl>`;
  for (const [first, second, expected] of [[preserve, reset, text("HH")], [reset, preserve, text("  HH", preserve)]]) {
    assert.deepEqual(await convert(document(merged(first!, second!, text("  HH ")))),
      await convert(document(merged("", "", expected!))));
  }
});
