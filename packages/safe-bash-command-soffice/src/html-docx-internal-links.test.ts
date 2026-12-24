import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-html-bookmark-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports and rereads,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 9c0df8824bbd66966b6b7915e8038d4b2131269412bbc528533173b706899aa3.
// Compare anchor/label ownership and actual destinations, not unrelated layout.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const textOf = (node: XmlElement) => [...elements(node)].filter(child => child.name === "w:t").map(child => child.text).join("");
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const paragraphs = nodes.filter(node => node.name === "w:p" && textOf(node));
  const links = paragraphs.flatMap((node, paragraph) => [...elements(node)].filter(child => child.name === "w:hyperlink").map(link => {
    assert.equal(attr(link, "r:id"), undefined, "internal links must not use external relationships");
    assert.ok(attr(link, "w:anchor"));
    return {paragraph, uri: "#" + attr(link, "w:anchor"), text: textOf(link)};
  }));
  const relationships = parts.has("word/_rels/document.xml.rels") ? parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children : [];
  assert.ok(!relationships.some(node => attr(node, "Type")?.endsWith("/hyperlink")));
  return {parts, nodes, links, text: paragraphs.map(textOf), targets: paragraphs.flatMap((node, paragraph) => [...elements(node)]
    .filter(child => child.name === "w:bookmarkStart").map(mark => ({name: attr(mark, "w:name"), paragraph, text: textOf(node)})))};
}
function unlinkHtml(node: DefaultTreeAdapterMap["node"]): void {
  if ("attrs" in node) for (const attr of node.attrs) if (attr.name === "href") attr.value = "";
  if ("childNodes" in node) node.childNodes.forEach(unlinkHtml);
}
function unlinkDocx(node: XmlElement): unknown {
  const {content: ignoredContent, ...element} = node;
  return {...element, children: node.children.flatMap(child => child.name === "w:hyperlink" ? child.children : [child]).map(unlinkDocx)};
}

for (const sample of cases) it(`preserves recorded HTML DOCX internal links: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.docx")!.slice(), {links, targets, text, parts, nodes} = inspect(output);
  assert.deepEqual(links, sample.links);
  assert.deepEqual(targets, sample.targets);
  assert.deepEqual(text, sample.text);
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.html"]);
  const plain = parse(sample.html); unlinkHtml(plain);
  const control = new Map([["/input.html", encode(serialize(plain))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], control).exitCode, 0);
  const unlinked = inspect(control.get("/input.docx")!);
  assert.deepEqual(unlinkDocx(nodes[0]!), unlinkDocx(unlinked.nodes[0]!));
  parts.delete("word/document.xml"); unlinked.parts.delete("word/document.xml");
  assert.deepEqual(parts, unlinked.parts, "link wrappers leave other package members unchanged");

  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  const pdfBytes = files.get("/input.pdf")!, pdf = await PDFDocument.load(pdfBytes), display = PdfDocument.load(pdfBytes);
  const annotations = pdf.getPages().flatMap((page, index) => (page.node.Annots()?.asArray() ?? []).map(ref => ({link: pdf.context.lookup(ref, PDFDict), page: index})));
  assert.equal(annotations.length, sample.links.length);
  for (const [index, {link, page}] of annotations.entries()) {
    const expected = sample.links[index]!, target = sample.targets.find(target => "#" + target.name === expected.uri)!;
    const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    assert.equal(display.getPage(page).evaluateDisplayList().glyphs.filter(glyph => {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
    }).map(glyph => glyph.unicode).join(""), expected.text);
    const destination = link.has(PDFName.of("Dest")) ? link.lookup(PDFName.of("Dest"), PDFArray) : link.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("D"), PDFArray);
    const targetPage = pdf.getPages().findIndex(page => page.ref.toString() === destination.get(0).toString());
    assert.ok(targetPage >= 0);
    const glyphs = display.getPage(targetPage).evaluateDisplayList().glyphs;
    const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(target.text);
    assert.ok(offset >= 0);
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - glyphs[offset]!.matrix[4]) < 1);
    assert.ok(Math.abs(destination.lookup(3, PDFNumber).asNumber() - glyphs[offset]!.bbox[3]) < 1);
  }
  assert.deepEqual(files.get("/input.docx"), output);
});

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`retains internal DOCX links through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "mixed")!, input = encode(sample.html), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", "docx", "/input.htm"];
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const output = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(output.links, sample.links);
    assert.deepEqual(output.targets, sample.targets);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), encode(sample.html));
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.docx", "/input.htm"]);
  } finally {await fs.destroy();}
});

it("keeps styled adjacent labels, escaped anchors, empty and unresolved links scoped", () => {
  const files = new Map([["/input.html", encode('<p>Same <a href="#&lt;&amp;&quot;Ω&gt;"><b>Sa</b><i>me</i></a><a href="#second">Same</a> Same <a href="">Same</a><a href="#missing">Same</a><a href="#empty"></a></p><p id="&lt;&amp;&quot;Ω&gt;">First</p><p id="second">Second</p>')]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {links, text, nodes} = inspect(files.get("/input.docx")!);
  assert.deepEqual(links, ['#<&"Ω>', "#second", "#missing"].map(uri => ({paragraph: 0, uri, text: "Same"})));
  assert.deepEqual(text, ["Same SameSame Same SameSame", "First", "Second"]);
  const link = nodes.find(node => node.name === "w:hyperlink")!;
  assert.deepEqual(link.children.map(run => ({text: textOf(run), bold: [...elements(run)].some(node => node.name === "w:b"), italic: [...elements(run)].some(node => node.name === "w:i")})),
    [{text: "Sa", bold: true, italic: false}, {text: "me", bold: false, italic: true}]);
});
