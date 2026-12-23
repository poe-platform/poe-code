import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli, runSofficeCliSync } from "./index.js";

const target = "https://example.com/report";
const query = "https://example.com/é?a=1&b=&amp;#results";
const wrapped = "wrapped ".repeat(20) + "label";
const encode = (text: string) => new TextEncoder().encode(text);
function document(linked: boolean, destination = query) {
  const link = (uri: string, label: string) => linked ? `<text:a xlink:href="${uri.replaceAll("&", "&amp;")}">${label}</text:a>` : `<text:span text:style-name="LinkColor">${label}</text:span>`;
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#ff0000"/></style:style><style:style style:name="LinkColor" style:family="text"><style:text-properties fo:color="#000080"/></style:style></office:automatic-styles><office:body><office:text>
    <text:p>  Préface ${link(target, 'Read <text:span text:style-name="Bold">report</text:span>')}${link(destination, 'R&amp;D')} after.</text:p>
    <text:p>Before ${link(destination, `<text:span text:style-name="Bold">${wrapped}</text:span>`)} after.</text:p>
    <text:p><text:a xlink:href="${target}"/>Empty <text:a>Missing</text:a> <text:a xlink:href="">Blank</text:a> <text:a xlink:href="&#35;local">Internal</text:a></text:p>
    </office:text></office:body></office:document-content>`)});
}

async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem(), original = source.slice();
  await writeFuseFile(fs, "/input.odt", source);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
  return readFuseFile(fs, "/output/input.pdf");
}

for (const route of ["command", "file"] as const) {
  it(`retains the supplied ODT external link as a PDF URI annotation (${route})`, async () => {
    const output = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-external-link.odt", import.meta.url))), route);
    const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before Read report after.");
    assert.deepEqual(display.annotations.map(a => a.uri), [target]);
  });

  it(`preserves exact ODT destinations, wrapped hit areas and nested styles (${route})`, async t => {
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch destinations"); });
    const control = PdfDocument.load(await convert(document(false), route));
    const output = await convert(document(true), route);
    const pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(pdf.renderPageToPng(0, {scale: 0.5}), control.renderPageToPng(0, {scale: 0.5}), "link metadata must preserve text, layout and paint");
    const glyphs = display.glyphs.filter(g => g.unicode.trim());
    const runs = [["Préface", undefined], ["Readreport", target], ["R&D", query], ["after.Before", undefined],
      [wrapped.split(" ").join(""), query], ["after.EmptyMissingBlankInternal", undefined]] as const;
    assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
    let offset = 0;
    for (const [text, uri] of runs) {
      for (const glyph of glyphs.slice(offset, offset + text.length)) {
        const hits = display.annotations.filter(a => (glyph.bbox[0] + glyph.bbox[2]) / 2 > a.rect[0] &&
          (glyph.bbox[0] + glyph.bbox[2]) / 2 < a.rect[2] && (glyph.bbox[1] + glyph.bbox[3]) / 2 > a.rect[1] &&
          (glyph.bbox[1] + glyph.bbox[3]) / 2 < a.rect[3]);
        assert.deepEqual(hits.map(a => a.uri), uri ? [uri] : [], `hit area for ${text}: ${glyph.unicode}`);
      }
      offset += text.length;
    }
    const independent = await PDFDocument.load(output), annotations = independent.getPage(0).node.Annots()!;
    assert.ok(annotations.size() >= 4, "wrapped label has multiple rectangles");
    for (let index = 0; index < annotations.size(); index++) {
      const annotation = annotations.lookup(index, PDFDict);
      assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
      const action = annotation.lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
      assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), index ? query : target);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });
}

for (const prefix of ["https://example.com/", "../discard/../guides/"])
it(`retains long ODT destinations from ${prefix} without truncation or repeated XML entity decoding`, async () => {
  const uri = prefix + "é".repeat(17000) + "%20One.odt?a=&amp;#intro";
  const expected = prefix.startsWith("https:") ? uri : "file:///guides/" + "%C3%A9".repeat(17000) + "%20One.odt?a=&amp;#intro";
  const output = await convert(document(true, uri), "file");
  const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  assert.ok(display.annotations.length >= 4);
  assert.ok(display.annotations.slice(1).every(a => a.uri === expected));
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and existing PDF on ODT link ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel link conversion");
  const source = document(true, "../manual.odt"), previous = encode("previous output");
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.pdf", previous);
  const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});

it("preserves synchronous ODT external anchor ownership across nested spans", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch destinations");});
  const input = document(true), original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "--outdir", "/output", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!), display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  const runs = [["Préface", undefined], ["Readreport", target], ["R&D", query], ["after.Before", undefined],
    [wrapped.split(" ").join(""), query], ["after.EmptyMissingBlankInternal", undefined]] as const;
  assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(([text]) => text).join(""));
  let offset = 0;
  for (const [text, uri] of runs) {
    for (const glyph of glyphs.slice(offset, offset + text.length)) {
      const hits = display.annotations.filter(a => (glyph.bbox[0] + glyph.bbox[2]) / 2 > a.rect[0] &&
        (glyph.bbox[0] + glyph.bbox[2]) / 2 < a.rect[2] && (glyph.bbox[1] + glyph.bbox[3]) / 2 > a.rect[1] &&
        (glyph.bbox[1] + glyph.bbox[3]) / 2 < a.rect[3]);
      assert.deepEqual(hits.map(a => a.uri), uri ? [uri] : [], `ownership for ${text}: ${glyph.unicode}`);
    }
    offset += text.length;
  }
  assert.ok(display.annotations.length >= 4, "wrapped labels retain separate line annotations");
  assert.deepEqual(files.get("/input.odt"), original);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const prefix of ["https://example.com/", "../discard/../guides/"])
it(`retains long synchronous ODT destinations from ${prefix} without repeated XML decoding`, () => {
  const uri = prefix + "é".repeat(17000) + "%20One.odt?a=&amp;#intro";
  const expected = prefix.startsWith("https:") ? uri : "file:///guides/" + "%C3%A9".repeat(17000) + "%20One.odt?a=&amp;#intro";
  const input = document(true, uri), original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.ok(display.annotations.length >= 4);
  assert.equal(display.annotations[0]!.uri, target);
  assert.ok(display.annotations.slice(1).every(a => a.uri === expected));
  assert.deepEqual(files.get("/input.odt"), original);
});

it("keeps ODP external anchors on their existing synchronous path", () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:text="text" xmlns:presentation="presentation" xmlns:style="style" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page><draw:frame draw:style-name="Neutral"><draw:text-box><text:p>Before <text:a xlink:href="../manual.odt">Read report</text:a> after.</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`)});
  const original = input.slice(), outputs: Uint8Array[] = [];
  for (const source of ["/deck.odp", "/documents/project/deck.odp"]) {
    const files = new Map([[source, input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "--outdir", "/output", source], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/output/deck.pdf")!, pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before Read report after.");
    assert.deepEqual(display.annotations, []);
    outputs.push(output);
    assert.deepEqual(files.get(source), original);
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
