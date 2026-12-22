import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {retainDocxText} from "./retained-docx-text.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

async function retained(input: Uint8Array, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), context = {fs, cwd: "/", env: {}, signal};
  const storage = new PagedStorage(context, 1);
  try {
    const source = {position: storage.allocate(0), size: input.length};
    for (let offset = 0; offset < input.length; offset += 16384) await storage.append(input.subarray(offset, offset + 16384));
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainDocxText(storage, source, context, "\n", undefined, blocks, "inline");
    const snapshot = blocks.snapshot(), result = [];
    for (let index = 0; index < snapshot.count; index++) {
      let text = "";
      const decoder = new TextDecoder();
      for await (const chunk of blocks.streamBlock(snapshot, index)) text += decoder.decode(chunk, {stream: true});
      text += decoder.decode();
      const styles = [];
      for await (const style of blocks.styles(snapshot, index)) styles.push(style);
      result.push({text, frame: await blocks.textFrame(snapshot, index), styles, alignment: await blocks.alignment(snapshot, index)});
    }
    return result;
  } finally {await storage.close(); await fs.destroy();}
}

// Actual LibreOffice WASM 2.7.2 exports, with Choice unwrapped and Fallback removed.
// Recorded reference: both labels survive, in separate paragraphs, Arial 12/#0066CC,
// in a 216x90pt frame with zero insets. No reference runtime runs in these tests.
for (const anchor of ["page", "paragraph", "inline"]) it(`retains standalone WPS ${anchor} frame paragraphs`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-wps-text-frame/${anchor}.docx`, import.meta.url));
  const result = await retained(input), frames = result.filter(item => item.frame);
  assert.deepEqual(result.filter(item => item.text).map(item => item.text), anchor === "inline"
    ? ["BEFORE ", "BOX FIRST", "BOX SECOND", " AFTER", "BODY SECOND"] : ["BOX FIRST", "BOX SECOND", "BEFORE  AFTER", "BODY SECOND"]);
  assert.deepEqual(frames.map(({text, frame}) => [text, frame!.width, frame!.height, frame!.first]), [
    ["BOX FIRST", 216, 90, true], ["BOX SECOND", 216, 90, false]
  ]);
  for (const {frame, styles} of frames) {
    assert.deepEqual(styles.map(style => [style.fontFamily, style.size, style.color]), [["Arial", 12, "0066cc"]]);
    assert.deepEqual(frame!.word!.insets, {left: 0, right: 0, top: 0, bottom: 0});
    assert.equal(frame!.word!.anchor, anchor === "inline" ? "inline" : "floating");
    // The reference DOCX exporter resolves the authored paragraph anchor to page offsets.
    assert.equal(frame!.word!.verticalRelativeFrom, "page");
    assert.deepEqual([frame!.x, frame!.y], anchor === "inline" ? [0, 0] : [180, 144]);
  }
  assert.equal(frames[0]!.frame!.word!.id, frames[1]!.frame!.word!.id);
});

const paragraph = (content: string) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr>${content}</w:r></w:p>`;
const frame = (content: string, width = "2743200") => `<w:drawing><wp:anchor simplePos="0" behindDoc="0"><wp:positionH relativeFrom="margin"><wp:posOffset>12700</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>25400</wp:posOffset></wp:positionV><wp:extent cx="${width}" cy="1143000"/><wp:wrapNone/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr lIns="12700" tIns="25400" rIns="38100" bIns="50800"/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:body><w:p><w:r><w:t>BEFORE</w:t>${body}<w:t>AFTER</w:t></w:r></w:p></w:body></w:document>`)});

it("keeps frame identity, paragraph styles, empty paragraphs and explicit breaks distinct", async () => {
  const content = paragraph("<w:t>First</w:t><w:br/><w:t>line</w:t>") + "<w:p/>" + paragraph("<w:t>Last</w:t>");
  const result = await retained(document(frame(content) + frame(paragraph("<w:t>Other</w:t>"))));
  const frames = result.filter(item => item.frame);
  for (const item of result.filter(item => item.text === "BEFORE" || item.text === "AFTER")) {
    assert.equal(item.alignment, undefined, "frame alignment must not leak into its owning paragraph");
    assert.equal(item.styles[0]?.fontFamily, undefined, "frame font must not leak into its owning run");
  }
  assert.deepEqual(frames.map(item => item.text), ["First\nline", "", "Last", "Other"]);
  assert.deepEqual(frames.map(item => item.frame!.first), [true, false, false, true]);
  assert.equal(frames[0]!.alignment, "center");
  assert.equal(frames[0]!.styles[0]!.fontFamily, "Courier");
  assert.equal(frames[0]!.styles[0]!.sourceFontFamily, "Courier New");
  assert.notEqual(frames[0]!.frame!.word!.id, frames[3]!.frame!.word!.id);
  assert.deepEqual(frames[0]!.frame!.word, {id: frames[0]!.frame!.word!.id, anchor: "floating", horizontalRelativeFrom: "margin", verticalRelativeFrom: "paragraph", insets: {left: 1, right: 3, top: 2, bottom: 4}});
  assert.deepEqual([frames[0]!.frame!.x, frames[0]!.frame!.y], [1, 2]);
});

it("streams large nested frame text through bounded retained storage", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const text = "é".repeat(17000), input = document(frame(paragraph(`<w:t>${text}</w:t>`)));
  assert.equal((await retained(input)).find(item => item.frame)!.text, text);
  const controller = new AbortController(); controller.abort(new Error("cancel frame import"));
  await assert.rejects(retained(input, controller.signal), /cancel frame import/);
});

it("exports standalone WPS paragraphs to ODT without losing text or changing input", async () => {
  const input = await readFile(new URL("./fixtures/docx-wps-text-frame/page.docx", import.meta.url)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const content = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.odt")).get("content.xml"));
    const paragraphs: string[] = [];
    const text = (node: XmlElement): string => node.localName === "custom-shape" || node.localName === "frame" ? "" : node.localName === "s" ? " ".repeat(Number(node.attributes.find(attr => attr.localName === "c")?.value ?? 1))
      : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
    const visit = (node: XmlElement) => {
      if (node.localName === "p") paragraphs.push(text(node));
      for (const child of node.children) visit(child);
    };
    visit(parseXml(content));
    assert.deepEqual(paragraphs.filter(Boolean), ["BEFORE  AFTER", "BOX FIRST", "BOX SECOND", "BODY SECOND"]);
    assert.ok(input.equals(await readFuseFile(fs, "/input.docx")));
  } finally {await fs.destroy();}
});

for (const anchor of ["page", "paragraph", "inline"]) it(`renders standalone WPS ${anchor} content once in PDF`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-wps-text-frame/${anchor}.docx`, import.meta.url)), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const text = pdf.getPage(0).extractText();
    for (const label of ["BOX FIRST", "BOX SECOND", "BEFORE", "AFTER", "BODY SECOND"]) assert.equal(text.split(label).length - 1, 1, label);
    assert.ok(input.equals(await readFuseFile(fs, "/input.docx")));
  } finally {await fs.destroy();}
});

it("rejects invalid WPS dimensions without publishing over an existing output", async () => {
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("existing");
  try {
    await writeFuseFile(fs, "/input.docx", document(frame(paragraph("<w:t>Box</w:t>"), "NaN")));
    await writeFuseFile(fs, "/input.odt", previous);
    const result = await runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
  } finally {await fs.destroy();}
});
