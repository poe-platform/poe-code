import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const mark = (cache = "OLD", identifier = "Ada2020") => `<text:bibliography-mark text:identifier="${identifier}" text:bibliography-type="book" text:title="Notes Ada2020">${cache}</text:bibliography-mark>`;
function document(body: string, prefix = "[", suffix = "]", numbered = false, styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text><text:p>BEFORE ${body} AFTER.</text:p><text:p>BODY SECOND.</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="100%"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#222222" style:letter-kerning="false"/></style:default-style><text:bibliography-configuration text:prefix="${prefix}" text:suffix="${suffix}" text:numbered-entries="${numbered}"/></office:styles></office:document-styles>`)
  });
}

it("streams long bibliography identifiers through bounded storage", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const identifier = "A".repeat(32769) + "&amp;é";
  const xml = await openRetainedXml(toByteSource(`<office:document-content ${ns}><office:body><office:text><text:p>${mark("OLD", identifier)} END</text:p></office:text></office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  const blocks = new RetainedOfficeBlocks(storage, signal), write = storage.write.bind(storage);
  storage.write = async (position, bytes) => {
    assert.ok(bytes.length <= 16384);
    return write(position, bytes);
  };
  try {
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) text += decoder.decode(bytes, {stream: true});
    text += decoder.decode();
    assert.equal(text, `[${"A".repeat(32769)}&é] END`);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
async function convert(input: Uint8Array, route: "command" | "sync") {
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, "/output/input.pdf");
  } finally {await fs.destroy();}
}
function display(pdf: Uint8Array) {
  const document = PdfDocument.load(pdf);
  assert.equal(document.pageCount, 1);
  return document.getPage(0).evaluateDisplayList();
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM word-citation-display
// controls: fresh/stale PDFs have identical pixels at 72/144/288 DPI.
// These compact inputs retain the citation attributes and paragraph formatting.
const recorded = [
  {name: "fresh", body: mark("[Ada2020]"), prefix: "[", suffix: "]", label: "[Ada2020]"},
  {name: "stale", body: mark(), prefix: "[", suffix: "]", label: "[Ada2020]"},
  {name: "custom", body: mark(), prefix: "(", suffix: ")", label: "(Ada2020)"},
  {name: "no delimiters", body: mark(), prefix: "", suffix: "", label: "Ada2020"},
  {name: "plain", body: "[Literal]", prefix: "(", suffix: ")", label: "[Literal]"}
];
for (const route of ["command", "sync"] as const) {
  for (const sample of recorded) it(`refreshes recorded unnumbered bibliography display: ${sample.name} (${route})`, async () => {
    const actual = display(await convert(document(sample.body, sample.prefix, sample.suffix, sample.name === "plain"), route));
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), `BEFORE ${sample.label} AFTER.BODY SECOND.`);
  });
  it(`preserves citation formatting and surrounding geometry (${route})`, async () => {
    const styles = '<style:style style:name="Citation" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#123456"/></style:style>';
    const input = (cache: string) => document(`<text:span text:style-name="Citation">${mark(cache)}</text:span> / ${mark(cache)}`, "[", "]", false, styles);
    const fresh = display(await convert(input("[Ada2020]"), route));
    const stale = display(await convert(input("OLD"), route));
    assert.deepEqual(stale, fresh);
    assert.ok(stale.glyphs.some(glyph => glyph.fontName.includes("Bold") && (glyph.fontName.includes("Italic") || glyph.fontName.includes("Oblique"))));
  });
  it(`refreshes empty caches and escaped identifiers without changing literal text (${route})`, async () => {
    const actual = display(await convert(document(`${mark("", "Ada&amp;2020")} / OLD / ${mark("wrong", "Grace2021")}`), route));
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BEFORE [Ada&2020] / OLD / [Grace2021] AFTER.BODY SECOND.");
  });
  it(`preserves imported DOCX citation title display (${route})`, async () => {
    const actual = display(await convert(document(mark("Notes Ada2020", " CITATION Ada2020 ")), route));
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BEFORE Notes Ada2020 AFTER.BODY SECOND.");
  });
  it(`keeps numbered bibliography labels on their existing path (${route})`, async () => {
    const actual = display(await convert(document(mark("[1]"), "[", "]", true), route));
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BEFORE [1] AFTER.BODY SECOND.");
  });
}
