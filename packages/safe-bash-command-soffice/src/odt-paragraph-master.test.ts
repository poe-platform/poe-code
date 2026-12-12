import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", range?: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
function document(assignment: string, parent = "", properties = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" ${assignment}><style:paragraph-properties ${properties}/></style:style></office:automatic-styles><office:body><office:text>${["First", "Second"].map(text => `<text:p text:style-name="Body">${text} <text:page-number>99</text:page-number>/<text:page-count>99</text:page-count></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${parent}</office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="360pt" fo:page-height="504pt" fo:margin="40pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Other"/><style:master-page style:name="Selected" style:page-layout-name="Layout"><style:footer><text:p>Page <text:page-number>99</text:page-number> of <text:page-count>99</text:page-count></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}

for (const route of ["command", "file"] as const) {
  for (const [fixture, pages] of [["repeat", 2], ["reset", 1]] as const) it(`preserves the recorded paragraph master ${fixture} boundary (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-master-${fixture}.odt`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, pages);
    assert.deepEqual(Array.from({length: pages}, (_, index) => pdf.getPage(index).extractText().trim()), pages === 2 ? ["First paragraph", "Second paragraph"] : ["First paragraph\nSecond paragraph"]);
  });

  for (const inherited of [false, true]) for (const range of [undefined, "2"]) for (const pageBreak of ["auto", "page"]) it(`paginates ${inherited ? "inherited" : "direct"} assignments before fields and page selection (${route}, ${range ?? "all"}, ${pageBreak})`, async () => {
    const parent = '<style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/>';
    const input = document(inherited ? 'style:parent-style-name="Parent"' : 'style:master-page-name="Selected"', parent, `fo:break-before="${pageBreak}"`);
    const pdf = await convert(input, route, range);
    assert.equal(pdf.pageCount, range ? 1 : 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), number = range ? 2 : index + 1;
      assert.deepEqual([page.width, page.height], [360, 504]);
      const glyph = page.evaluateDisplayList().glyphs.find(glyph => glyph.baselineY > page.height / 2)!;
      assert.equal(glyph.matrix[4], 40);
      assert.ok(Math.abs(page.height - glyph.baselineY - 50.3) < 0.01);
      assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), [`${number === 1 ? "First" : "Second"} ${number}/2`, `Page ${number} of 2`].sort());
    }
  });

  for (const assignment of ["", 'style:master-page-name="Missing"', 'style:master-page-name=""']) it(`does not create boundaries for absent or unresolved assignments (${route}, ${assignment})`, async () => {
    const pdf = await convert(document(assignment), route);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText().trim(), "First 1/1\nSecond 1/1");
  });
}
