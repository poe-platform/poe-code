import assert from "node:assert/strict";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-outline-levels.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
type Route = "file" | "sync" | "async" | "command";
async function convert(rtf: string, format: string, route: Route) {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", format, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    const extension = format.split(":")[0];
    if (route === "file" || route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${extension}`, "input.rtf"].sort());
    return route === "sync" || route === "async" ? files.get(`/input.${extension}`)! : await readFuseFile(fs, `/input.${extension}`);
  } finally {await fs.destroy();}
}
function editable(bytes: Uint8Array, format: "docx" | "odt") {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true});
  const nodes = [...elements(root)];
  return nodes.filter(n => n.name === "w:p" || n.name === "text:p" || n.name === "text:h").map(p => {
    const children = [...elements(p)];
    const outline = attr(children.find(n => n.name === "w:outlineLvl"), "w:val");
    if (format === "docx") assert.equal(children.some(n => n.name === "w:pStyle" && attr(n, "w:val")?.startsWith("Heading")), false);
    else if (p.name === "text:h") {
      const style = attr(p, "text:style-name");
      assert.ok(style, "heading must explicitly retain its paragraph style");
      if (style !== "Standard") assert.ok([undefined, "Standard"].includes(attr(nodes.find(n => n.name === "style:style" && attr(n, "style:name") === style), "style:parent-style-name")));
    }
    const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1))
      : node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? text(c) : "").join("");
    return {text: format === "docx" ? children.filter(n => n.name === "w:t").map(n => n.text).join("") : text(p), outlineLevel: format === "docx" ? outline === undefined || outline === "9" ? 0 : Number(outline) + 1 : p.name === "text:h" ? Number(attr(p, "text:outline-level")) : 0};
  });
}
async function outlines(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes), painted = PdfDocument.load(bytes), result: {title: string; depth: number; page: number}[] = [];
  const walk = (parent: PDFDict, depth: number) => {
    let previous: PDFRef | undefined;
    for (let ref = parent.get(PDFName.of("First")); ref instanceof PDFRef;) {
      const item = pdf.context.lookup(ref, PDFDict);
      assert.equal(pdf.context.lookup(item.get(PDFName.of("Parent"))), parent);
      assert.equal(item.get(PDFName.of("Prev")), previous);
      const destination = item.lookup(PDFName.of("Dest"), PDFArray);
      const page = pdf.getPages().findIndex(p => p.ref === destination.get(0));
      assert.ok(page >= 0);
      assert.equal(destination.lookup(1, PDFName).asString(), "/XYZ");
      const title = item.lookup(PDFName.of("Title"), PDFString, PDFHexString).decodeText();
      const glyphs = painted.getPage(page).evaluateDisplayList().glyphs;
      const start = glyphs.map(g => g.unicode).join("").indexOf(title);
      assert.ok(start >= 0);
      const top = Math.max(...glyphs.slice(start, start + title.length).map(g => g.bbox[3]));
      const target = destination.lookup(3, PDFNumber).asNumber();
      assert.ok(target >= top - 0.01 && target <= top + glyphs[start]!.fontSize / 2, `${title}: destination ${target}, heading top ${top}`);
      result.push({title, depth, page});
      if (item.has(PDFName.of("First"))) walk(item, depth + 1);
      previous = ref; ref = item.get(PDFName.of("Next"));
    }
    assert.equal(parent.get(PDFName.of("Last")), previous);
  };
  const root = pdf.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (root) walk(root, 0);
  return result;
}
// The retained and buffered importers are distinct; ODT uses one shared HTML bridge.
for (const route of ["file", "sync"] as const) for (const sample of reference.cases)
for (const format of (route === "file" ? ["docx", "odt", "pdf"] : ["docx", "pdf"]) as readonly ("docx" | "odt" | "pdf")[])
it(`retains RTF paragraph outline levels: ${sample.name} to ${format} (${route})`, async () => {
  const bytes = await convert(sample.rtf[format === "odt" ? "odt" : "docx"], format, route);
  if (format === "pdf") assert.deepEqual(await outlines(bytes), sample.outline);
  else assert.deepEqual(editable(bytes, format), sample.paragraphs);
});
for (const route of ["async", "command"] as const) it(`exposes RTF paragraph outline levels through ${route}`, async () => {
  const sample = reference.cases.find(c => c.name === "hierarchy")!;
  assert.deepEqual(await outlines(await convert(sample.rtf.docx, "pdf", route)), sample.outline);
});
for (const route of ["file", "sync"] as const) it(`preserves RTF heading paint and honors disabled bookmarks (${route})`, async () => {
  const sample = reference.cases.find(c => c.name === "hierarchy")!;
  const control = sample.rtf.docx.replaceAll("\\outlinelevel0", "").replaceAll("\\outlinelevel1", "");
  const actual = await convert(sample.rtf.docx, "pdf", route), plain = await convert(control, "pdf", route);
  assert.deepEqual(PdfDocument.load(actual).getPage(0).evaluateDisplayList(), PdfDocument.load(plain).getPage(0).evaluateDisplayList());
  assert.deepEqual(await outlines(await convert(sample.rtf.docx, 'pdf:writer_pdf_Export:{"ExportBookmarks":{"type":"boolean","value":"false"}}', route)), []);
});
for (const mode of ["input limit", "output limit", "publish", "cancel"] as const) it(`keeps RTF paragraph outlines atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = encode(reference.cases.find(c => c.name === "hierarchy")!.rtf.docx), saved = encode("previous document");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", saved);
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish") throw new Error(mode);
      if (mode === "cancel") controller.abort();
      return fs.publish!(...args);
    }
  };
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: backing, ...sinks, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}}));
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.equal(scratch.size, 0);
});

for (const format of ["docx", "odt"] as const) it(`changes only paragraph outline metadata in ${format}`, async () => {
  const sample = reference.cases.find(c => c.name === "hierarchy")!;
  const control = sample.rtf[format].replaceAll("\\outlinelevel0", "").replaceAll("\\outlinelevel1", "");
  const actual = readZipArchiveEntries(await convert(sample.rtf[format], format, "file"));
  const plain = readZipArchiveEntries(await convert(control, format, "file"));
  assert.deepEqual([...actual.keys()].sort(), [...plain.keys()].sort());
  const documentPart = format === "docx" ? "word/document.xml" : "content.xml";
  for (const [name, bytes] of actual) {
    if (name !== documentPart) {assert.deepEqual(bytes, plain.get(name), name); continue;}
    let xml = decode(bytes);
    for (const level of [1, 2]) xml = xml.replaceAll(`<w:outlineLvl w:val="${level - 1}"/>`, "")
      .replaceAll(`<text:h text:outline-level="${level}" text:style-name="Standard"`, "<text:p")
      .replaceAll(`<text:h text:outline-level="${level}"`, "<text:p");
    xml = xml.replaceAll("</text:h>", "</text:p>");
    if (format === "docx") xml = xml.replaceAll("<w:pPr></w:pPr>", "");
    assert.equal(xml, decode(plain.get(name)!));
  }
});
