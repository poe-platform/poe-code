import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", range?: string) {
  const fs = createMemoryFuseFileSystem(), original = Uint8Array.from(input);
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({PageRange: {type: "string", value: range}})}` : "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
const document = (body: string, footer: string, page = "") => createStoredZipArchive({
  "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties ${page}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
});

for (const route of ["command", "file"] as const) {
  for (const range of [undefined, "2"]) it(`resolves the supplied footer count before page selection (${route}, ${range ?? "all"})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer-count.odt", import.meta.url)));
    const pdf = await convert(input, route, range);
    assert.equal(pdf.pageCount, range ? 1 : 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const lines = pdf.getPage(index).extractText().trim().split("\n").filter(Boolean).sort();
      assert.deepEqual(lines, [range || index ? "Second page" : "First page", "Total: 2"]);
    }
  });

  it(`resolves cached, empty and nested footer fields on one page while preserving literals (${route})`, async () => {
    const input = document("<text:p>Body</text:p>", '<text:p>Literal:99 Total:<text:page-count>99</text:page-count> Empty:<text:page-count/> Nested:<text:span><text:page-count><text:span><![CDATA[99]]></text:span></text:page-count></text:span> Again:<text:page-count></text:page-count> &amp; end</text:p>');
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n").filter(Boolean).sort(), ["Body", "Literal:99 Total:1 Empty:1 Nested:1 Again:1 & end"]);
  });

  it(`resolves footer totals after automatic pagination (${route})`, async () => {
    const input = document(Array.from({length: 20}, () => "<text:p>Body</text:p>").join(""), "<text:p>Total:<text:page-count>99</text:page-count> Literal:99</text:p>", 'fo:page-width="300pt" fo:page-height="140pt" fo:margin="40pt"');
    const pdf = await convert(input, route);
    assert.ok(pdf.pageCount > 1);
    for (let index = 0; index < pdf.pageCount; index++) assert.ok(pdf.getPage(index).extractText().split("\n").includes(`Total:${pdf.pageCount} Literal:99`));
  });
}
