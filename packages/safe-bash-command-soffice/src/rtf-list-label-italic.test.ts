import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-label-italic.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
async function convert(input: Uint8Array, target: string, route: "sync" | "async" | "file" | "command", format = "rtf") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), source = `/input.${format}`, destination = `/output/input.${target}`;
  const files = new Map([[source, input]]), args = ["--convert-to", target, "--outdir", "/output", source];
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, source, input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => {if (target === "pdf") assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {if (target === "pdf") assert.ok(args[3].length <= 16384); return write(...args);};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, source), original);
    return route === "sync" || route === "async" ? files.get(destination)! : await readFuseFile(fs, destination);
  } finally {await fs.destroy();}
}
function verifyEditable(output: Uint8Array, target: string, italic: boolean) {
  const parts = readZipArchiveEntries(output);
  if (target === "docx") {
    const level = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))].find(node => node.localName === "lvl")!;
    assert.ok(level, "native list level");
    const property = [...elements(level)].find(node => node.name === "w:i");
    assert.equal(property !== undefined && attr(property, "val") !== "0", italic);
    assert.ok(![...elements(parseXml(decode(parts.get("word/document.xml"))))].some(node => node.name === "w:i" && attr(node, "val") !== "0"), "body stays regular");
  } else {
    const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
    const styles = [...content, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const list = content.find(node => node.name === "text:list")!;
    const style = styles.find(node => node.name === "text:list-style" && attr(node, "name") === attr(list, "style-name"))!;
    const level = style.children.find(node => node.name === "text:list-level-style-number")!;
    const label = styles.find(node => node.name === "style:style" && attr(node, "name") === attr(level, "style-name"));
    assert.equal(label?.children.some(node => attr(node, "font-style") === "italic") ?? false, italic);
  }
}
function verifyPdf(output: Uint8Array, italic: boolean) {
  const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("").trim()), ["1.First item.", "2.Second item.", "AFTER."]);
  for (const [index, line] of lines.entries()) {
    assert.ok(Math.abs(line[0]!.matrix[4] - [90.1, 90.1, 72.1][index]!) < 0.02);
    assert.ok(Math.abs(line[0]!.baselineY - [708.8, 695, 681.2][index]!) < 0.02);
  }
  for (const [index, line] of lines.entries()) for (const [position, glyph] of line.entries()) {
    assert.equal(glyph.fontName, index < 2 && position < 2 && italic ? "LiberationSerif-Italic" : "LiberationSerif");
    assert.equal(glyph.fontSize, 12);
  }
}
// Recorded LibreOffice WASM converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0:
// w:i in the active numbering level; fo:font-style="italic" in its ODT label style;
// LiberationSerif-Italic for PDF labels, regular LiberationSerif for all body runs.
for (const route of ["sync", "file"] as const) for (const sample of cases) if (route !== "sync" || sample.target !== "odt")
it(`retains RTF ${sample.variant} list-label italics in ${sample.target} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const output = await convert(input, sample.target, route), italic = sample.variant === "italic";
  if (sample.target === "pdf") verifyPdf(output, italic);
  else {
    verifyEditable(output, sample.target, italic);
    const control = cases.find(c => c.target === sample.target && c.variant === "default")!;
    const plain = await convert(encode(control.rtf), sample.target, route);
    if (sample.target === "docx") assert.deepEqual(readZipArchiveEntries(output).get("word/document.xml"), readZipArchiveEntries(plain).get("word/document.xml"), "body runs and AFTER stay unchanged");
    assert.equal(decode(await convert(output, "txt", route, sample.target)), decode(await convert(plain, "txt", route, sample.target)));
  }
});
for (const route of ["async", "command"] as const) it(`retains italic labels through ${route}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "italic")!;
  verifyPdf(await convert(encode(sample.rtf), "pdf", route), true);
});
for (const target of ["docx", "odt"]) it(`retains italic labels when reopening ${target}`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === "italic")!;
  const output = await convert(encode(sample.rtf), target, "file"), other = target === "docx" ? "odt" : "docx";
  verifyEditable(await convert(output, other, "file", target), other, true);
  const glyphs = PdfDocument.load(await convert(output, "pdf", "file", target)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.unicode === "1" || g.unicode === "2").length, 2);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y && g.unicode.trim()));
  for (const [index, line] of lines.entries()) for (const [position, glyph] of line.entries()) assert.equal(glyph.fontName.endsWith("Italic"), index < 2 && position < 2);
});
it("honors explicit i0", async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "italic")!;
  verifyPdf(await convert(encode(sample.rtf.replace("\\i\\fi", "\\i\\i0\\fi")), "pdf", "file"), false);
});
for (const [setting, font] of [[String.raw`\b\i`, "LiberationSerif-BoldItalic"], [String.raw`\b\i0`, "LiberationSerif-Bold"]] as const)
it(`keeps label weight independent of ${setting}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "italic")!;
  const source = sample.rtf.replace(String.raw`\i\fi`, `${setting}\\fi`);
  const glyphs = PdfDocument.load(await convert(encode(source), "pdf", "sync")).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.unicode === "1" || g.unicode === "2").map(g => g.fontName), [font, font]);
  assert.ok(glyphs.filter(g => g.unicode === "F" || g.unicode === "S" || g.unicode === "A").every(g => g.fontName === "LiberationSerif"));
});
it("keeps italic state within its own list level", async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "italic")!;
  const source = sample.rtf.replace(String.raw`\listid1}}`, String.raw`{\listlevel\levelnfc0\levelstartat1}\listid1}}`)
    .replace("Second item.", String.raw`\ilvl1 Second item.`);
  const pdf = PdfDocument.load(await convert(encode(source), "pdf", "file"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(g => g.unicode === "1").map(g => g.fontName), ["LiberationSerif-Italic", "LiberationSerif"]);
  assert.ok(glyphs.filter(g => g.unicode === "F" || g.unicode === "S" || g.unicode === "A").every(g => g.fontName === "LiberationSerif"));
});
for (const failure of ["cancel", "output-limit"] as const) it(`preserves italic-list source and previous output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel italic list");
  const sample = cases.find(c => c.target === "docx" && c.variant === "italic")!;
  const input = encode(sample.rtf), previous = encode("saved DOCX");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    let cancelled = false;
    if (failure === "cancel") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        if (decode(bytes).includes("<w:numPr>")) {cancelled = true; controller.abort(reason);}
        return write.call(this, position, bytes);
      });
    }
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    if (failure === "cancel") assert.ok(cancelled, "cancel during serialization");
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
