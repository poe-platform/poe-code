import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFDocument, PDFDict, PDFName, PDFString, PDFHexString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const target = "https://example.com/é?a=1&b=&amp;#section-2";
const wrapped = "wrapped ".repeat(12) + "label";
function deck(linked: boolean, uri = target, rotation = 0) {
  const run = (text: string, id?: string) => `<a:r><a:rPr sz="1800">${linked && id ? `<a:hlinkClick r:id="${id}"/>` : ""}</a:rPr><a:t>${text}</a:t></a:r>`;
  return createStoredZipArchive({
    "ppt/presentation.xml": encode('<p:presentation><p:sldSz cx="9144000" cy="6858000"/></p:presentation>'),
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm rot="${rotation * 60000}"><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="4572000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:p>${run("Before ")}${run(wrapped, "link")}${run(" after")}</a:p><a:p>${run("Missing", "missing")}${run("Internal", "internal")}${run("Image", "image")}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`),
    "ppt/slides/_rels/slide1.xml.rels": encode(`<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${uri.replaceAll("&", "&amp;")}"/><Relationship Id="internal" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" TargetMode="External" Target="https://example.com/image"/></Relationships>`)
  });
}
async function convert(source: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", source);
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), source);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}
for (const route of ["command", "file"] as const) {
  for (const name of ["report", "fragment"]) it(`retains attached PPTX ${name} link (${route})`, async () => {
    const source = new Uint8Array(readFileSync(new URL(`./fixtures/pptx-text-link-${name}.pptx`, import.meta.url)));
    const pdf = PdfDocument.load(await convert(source, route));
    assert.ok(pdf.extractText().includes("Open report"));
    const links = pdf.getPage(0).evaluateDisplayList().annotations;
    assert.ok(links.length);
    assert.ok(links.every(a => a.uri === "https://example.com/report" + (name === "fragment" ? "#section-2" : "")));
  });
  for (const rotation of [0, 90]) it(`keeps mixed and wrapped PPTX links over their own glyphs (${route}, ${rotation} degrees)`, async t => {
    const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("No target fetch");});
    const control = PdfDocument.load(await convert(deck(false, target, rotation), route));
    const output = await convert(deck(true, target, rotation), route), pdf = PdfDocument.load(output);
    assert.deepEqual(pdf.renderPageToPng(0), control.renderPageToPng(0));
    const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs.filter(g => g.unicode.trim());
    const runs = [["Before", false], [wrapped.split(" ").join(""), true], ["afterMissingInternalImage", false]] as const;
    assert.equal(glyphs.map(g => g.unicode).join(""), runs.map(r => r[0]).join(""));
    let offset = 0;
    for (const [label, linked] of runs) {
      for (const glyph of glyphs.slice(offset, offset + label.length)) {
        const [x1,y1,x2,y2] = glyph.bbox;
        const hits = display.annotations.filter(a => (x1+x2)/2 > a.rect[0] && (x1+x2)/2 < a.rect[2] && (y1+y2)/2 > a.rect[1] && (y1+y2)/2 < a.rect[3]);
        assert.deepEqual(hits.map(a => a.uri), linked ? [target] : [], `${label}: ${glyph.unicode}`);
      }
      offset += label.length;
    }
    assert.ok(new Set(display.annotations.map(a => a.rect[1])).size > 1, "link wraps across lines");
    const annotations = (await PDFDocument.load(output)).getPage(0).node.Annots()!;
    for (let i = 0; i < annotations.size(); i++) {
      const annotation = annotations.lookup(i, PDFDict);
      assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
      const action = annotation.lookup(PDFName.of("A"), PDFDict);
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
      assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), target);
    }
    assert.equal(fetch.mock.callCount(), 0);
  });
}
it("retains a long PPTX target without truncation or double entity decoding", async () => {
  const uri = "https://example.com/" + "é".repeat(17000) + "?a=&amp;#fragment";
  const display = PdfDocument.load(await convert(deck(true, uri), "file")).getPage(0).evaluateDisplayList();
  assert.ok(display.annotations.length);
  assert.ok(display.annotations.every(a => a.uri === uri));
});
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and existing PDF on PPTX link ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel conversion");
  const source = deck(true), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.pptx", source);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
