import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (text: string) => new TextEncoder().encode(text);
function fixture(kind: string) {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-endnote-internal-links/endnote.docx", import.meta.url)));
  if (kind === "endnote") return source;
  return createStoredZipArchive(Object.fromEntries([...readZipArchiveEntries(source)].map(([path, bytes]) =>
    [path.replaceAll("endnote", "footnote"), encode(decode(bytes).replaceAll("endnote", "footnote"))])));
}

async function convert(source: Uint8Array, route = "command") {
  const backing = createMemoryFuseFileSystem(), original = source.slice(), files = new Map([["/source.docx", source]]);
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    if (route !== "async") assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
    return route === "async" ? files.get("/source.pdf")! : await readFuseFile(backing, "/source.pdf");
  } finally {await backing.destroy();}
}

// These compact fixtures retain the recorded LibreOffice WASM note label and
// body bookmark. Check navigation against rendered text, not fixed coordinates.
for (const kind of ["endnote", "footnote"]) for (const route of ["command", "async", "file"]) it(`renders a ${kind} bookmark link through ${route}`, async () => {
  const output = await convert(fixture(kind), route), pdf = await PDFDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  const page = pdf.getPage(0), annotations = page.node.Annots();
  const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  const selected = (link: PDFDict) => {
    const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    return display.glyphs.filter(glyph => {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY;
      return x >= rect[0]! && x < rect[2]! && y >= rect[1]! && y < rect[3]!;
    }).map(glyph => glyph.unicode).join("");
  };
  const links = Array.from({length: annotations?.size() ?? 0}, (_, index) => annotations!.lookup(index, PDFDict))
    .filter(link => selected(link) !== "1");
  assert.equal(links.length, 1, "one ordinary hyperlink, independent of citation navigation");
  const link = links[0]!, action = link.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
  const destination = action.lookup(PDFName.of("D"), PDFArray);
  assert.equal(destination.get(0).toString(), page.ref.toString());
  assert.equal(destination.get(1).toString(), "/XYZ");
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body afterDestination text1 Note before Jump to target Note after");
  assert.equal(selected(link), "Jump to target");
  const target = display.glyphs.find(glyph => glyph.unicode === "D")!;
  assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - target.matrix[4]) < 0.2);
  const top = destination.lookup(3, PDFNumber).asNumber();
  assert.ok(top >= target.baselineY && top <= target.baselineY + target.fontSize);
});

for (const kind of ["endnote", "footnote"]) for (const mode of ["shaped", "wrapped styles", "external", "missing", "streamed target"]) it(`keeps ${kind} link boundaries and formatting: ${mode}`, async () => {
  const parts = readZipArchiveEntries(fixture(kind)), path = `word/${kind}s.xml`;
  let note = decode(parts.get(path)!);
  const label = mode === "shaped" ? "Jump שָׁלוֹם to target" : mode === "wrapped styles" ? "Jump to target ".repeat(14).trim() : "Jump to target";
  if (mode === "wrapped styles") {
    const start = note.indexOf('<w:hyperlink w:anchor="Destination">'), end = note.indexOf("</w:hyperlink>", start);
    const run = (text: string, properties: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="20"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    note = note.slice(0, start) + '<w:hyperlink w:anchor="Destination">' + run("Jump ", '<w:b/><w:color w:val="123456"/><w:u w:val="none"/>')
      + run(label.slice(5), '<w:i/><w:u w:val="double"/>') + note.slice(end);
  } else note = note.replace("Jump to target", label);
  if (mode === "external") {
    note = note.replace('w:anchor="Destination"', 'r:id="link"');
    parts.set(`word/_rels/${kind}s.xml.rels`, encode('<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/reference" TargetMode="External"/></Relationships>'));
  }
  if (mode === "missing") note = note.replace('w:anchor="Destination"', 'w:anchor="missing"');
  if (mode === "streamed target") {
    const target = "é目".repeat(3500) + "&amp;&quot;&lt;&gt;";
    note = note.replace('w:anchor="Destination"', `w:anchor="${target}"`);
    parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")!).replace('w:name="Destination"', `w:name="${target}"`)));
  }
  parts.set(path, encode(note));
  const output = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  const pdf = await PDFDocument.load(output), display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  const annotations = pdf.getPage(0).node.Annots();
  const links = Array.from({length: annotations?.size() ?? 0}, (_, index) => {
    const link = annotations!.lookup(index, PDFDict), rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    const glyphs = display.glyphs.filter(glyph => {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      return x >= rect[0]! && x < rect[2]! && glyph.baselineY >= rect[1]! && glyph.baselineY < rect[3]!;
    });
    return {action: link.lookup(PDFName.of("A"), PDFDict), glyphs, text: glyphs.map(glyph => glyph.unicode).join("")};
  }).filter(link => link.text !== "1");
  if (mode === "missing") {assert.equal(links.length, 0); return;}
  assert.ok(links.length > 0);
  if (mode === "external") assert.ok(display.annotations.some(link => link.uri === "https://example.com/reference"));
  for (const {action} of links) {
    assert.equal(action.get(PDFName.of("S")), PDFName.of(mode === "external" ? "URI" : "GoTo"));
    if (mode !== "external") assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0), pdf.getPage(0).ref);
  }
  const selected = links.map(link => link.text.trim()).join(" ");
  if (mode === "shaped") {
    assert.ok(selected.startsWith("Jump ") && selected.endsWith(" to target"), selected);
    assert.ok(selected.includes("ש") && selected.includes("ם"), selected);
  } else assert.equal(selected, label);
  if (mode === "wrapped styles") {
    assert.ok(links.length > 1);
    assert.deepEqual(links[0]!.glyphs[0]!.color, {r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255});
    assert.ok(links[0]!.glyphs[0]!.fontName?.includes("Bold"));
    assert.ok(links.at(-1)!.glyphs.at(-1)!.fontName?.includes("Italic"));
  }
});

it("resolves an endnote link back to a body bookmark on an earlier page", async () => {
  const parts = readZipArchiveEntries(fixture("endnote"));
  parts.set("word/endnotes.xml", encode(decode(parts.get("word/endnotes.xml")!).replace('<w:endnote w:id="1"><w:p><w:pPr>', '<w:endnote w:id="1"><w:p><w:pPr><w:pageBreakBefore/>')));
  const output = await convert(createStoredZipArchive(Object.fromEntries(parts))), pdf = await PDFDocument.load(output);
  assert.equal(pdf.getPageCount(), 2);
  const display = PdfDocument.load(output).getPage(1).evaluateDisplayList(), annotations = pdf.getPage(1).node.Annots()!;
  const target = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "D")!;
  const links = Array.from({length: annotations.size()}, (_, index) => annotations.lookup(index, PDFDict)).filter(link => {
    const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    return display.glyphs.some(glyph => glyph.unicode === "J" && glyph.matrix[4] + glyph.advanceWidth / 2 >= rect[0]! && glyph.matrix[4] + glyph.advanceWidth / 2 < rect[2]! && glyph.baselineY >= rect[1]! && glyph.baselineY < rect[3]!);
  });
  assert.equal(links.length, 1);
  const action = links[0]!.lookup(PDFName.of("A"), PDFDict), destination = action.lookup(PDFName.of("D"), PDFArray);
  assert.equal(action.get(PDFName.of("S")), PDFName.of("GoTo"));
  assert.equal(destination.get(0), pdf.getPage(0).ref);
  assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - target.matrix[4]) < 0.2);
  assert.ok(Math.abs(destination.lookup(3, PDFNumber).asNumber() - target.baselineY) < target.fontSize);
});

for (const mode of ["output limit", "cancellation"] as const) it(`keeps internal endnote PDF output atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), handles = new Set<unknown>();
  const source = fixture("endnote"), previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancellation") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), mode === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
