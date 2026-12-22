import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-section-columns/reference.json" with {type: "json"};

// Original ODT-to-PDF line positions recorded with LibreOffice WASM 2.7.2.
// The style-namespace dont-balance diagnostic is deliberately ignored; only
// text:dont-balance-text-columns controls whether the section balances.
for (const sample of reference) it(`flows body section columns: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-section-columns/${sample.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.fontSize === 12));
    const lines: {text: string; x: number; y: number}[] = [];
    for (const glyph of glyphs) {
      const y = 792 - glyph.baselineY;
      let line = lines.at(-1);
      if (!line || Math.abs(line.y - y) > 0.01) {
        line = {text: "", x: glyph.matrix[4], y}; lines.push(line);
      }
      line.text += glyph.unicode;
    }
    assert.deepEqual(lines.map(line => line.text.trimEnd()), sample.lines.map(line => line.text.trimEnd()));
    for (const [index, expected] of sample.lines.entries()) {
      const line = lines[index]!;
      assert.ok(Math.abs(line.x - expected.x) < 0.11, `${line.text}: x ${line.x} != ${expected.x}`);
      assert.ok(Math.abs(line.y - expected.y) < 0.11, `${line.text}: y ${line.y} != ${expected.y}`);
    }
  } finally {await fs.destroy();}
});

const encoder = new TextEncoder();
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, styles: string) {
  return createStoredZipArchive({
    "content.xml": encoder.encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Inherited" style:family="section" style:parent-style-name="Columns"/></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encoder.encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
const columns = (attributes = "", count = "2") => `<style:style style:name="Columns" style:family="section"><style:section-properties ${attributes}><style:columns fo:column-count="${count}" fo:column-gap="12pt"/></style:section-properties></style:style>`;

for (const balanced of [true, false]) it(`inherits named section columns and resolves an alternate text prefix (balance=${balanced})`, async () => {
  const input = document('<t:p>Before</t:p><t:section t:style-name="Inherited"><t:p>A1</t:p><t:p>A2</t:p><t:p>A3</t:p><t:p>A4</t:p></t:section><t:p>After</t:p>', columns(`t:dont-balance-text-columns="${!balanced}"`));
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeA1A2A3A4After");
  const first = glyphs[6]!, third = glyphs[10]!, after = glyphs[14]!;
  assert.equal(first.matrix[4], glyphs[0]!.matrix[4]);
  assert.equal(third.matrix[4] - first.matrix[4], balanced ? 258 : 0);
  assert.equal(after.matrix[4], first.matrix[4]);
  assert.ok(after.baselineY < first.baselineY);
  if (balanced) assert.equal(third.baselineY, first.baselineY);
});

for (const failure of ["invalid columns", "cyclic style", "output limit", "cancelled"] as const)
it(`leaves the input and existing PDF intact on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<t:section t:style-name="Inherited"><t:p>Body</t:p></t:section>', failure === "cyclic style"
    ? '<style:style style:name="Columns" style:family="section" style:parent-style-name="Inherited"/>'
    : columns("", failure === "invalid columns" ? "0" : "2"));
  const previous = encoder.encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancelled") {
      const set = RetainedOfficeBlocks.prototype.setSectionStories;
      t.mock.method(RetainedOfficeBlocks.prototype, "setSectionStories", async function (this: RetainedOfficeBlocks, ...args: Parameters<typeof set>) {
        await set.apply(this, args); controller.abort();
      });
    }
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, signal: controller.signal,
      ...(failure === "output limit" ? {limits: {maxOutputBytes: 10}} : {}), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancelled") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "output limit") await assert.rejects(operation, {message: "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
