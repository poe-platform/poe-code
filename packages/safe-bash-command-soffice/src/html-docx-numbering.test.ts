import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxNumbering} from "./docx-numbering.js";
import {parseHtmlBlocks} from "./html.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const child = (node: XmlElement | undefined, name: string) => node?.children.find(node => node.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
async function convert(html: string) {
  const fs = createMemoryFuseFileSystem(), input = encode(html);
  try {
    await writeFuseFile(fs, "/list.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/list.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    return readZipArchiveEntries(await readFuseFile(fs, "/output/list.docx"));
  } finally {await fs.destroy();}
}
function paragraphs(parts: Map<string, Uint8Array>) {
  const root = parseXml(decode(parts.get("word/document.xml")));
  const numbering = parts.has("word/numbering.xml") ? parseXml(decode(parts.get("word/numbering.xml"))) : undefined;
  const marker = docxNumbering(numbering, undefined);
  return [...elements(root)].filter(node => node.localName === "p").map(node => {
    const properties = child(child(node, "pPr"), "numPr");
    return {text: [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""),
      label: marker(node)?.marker, level: attr(child(properties, "ilvl"), "val"), id: attr(child(properties, "numId"), "val")};
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM: default/start/type/item
// restart exports and independent edits that clone Gamma's list properties,
// replacing only its text with Delta. No native or WASM runtime in this suite.
for (const [name, attributes, restart, labels, appended] of [
  ["decimal", "", "", ["1.", "2.", "3."], "4."],
  ["start seven", 'start="7"', "", ["7.", "8.", "9."], "10."],
  ["upper alphabet", 'type="A" start="3"', "", ["C.", "D.", "E."], "F."],
  ["item restart", "", 'value="7"', ["1.", "7.", "8."], "9."],
] as const) it(`exports editable HTML DOCX numbering and continues an appended item: ${name}`, async () => {
  const parts = await convert(`<p>Before</p><ol ${attributes}><li>Alpha</li><li ${restart}>Beta</li><li>Gamma</li></ol><p>After</p>`);
  assert.ok(parts.has("word/numbering.xml"), "editable numbering part");
  const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels")));
  assert.ok(relationships.children.some(node => attr(node, "Target") === "numbering.xml" && attr(node, "Type")?.endsWith("/numbering")));
  const types = parseXml(decode(parts.get("[Content_Types].xml")));
  assert.ok(types.children.some(node => attr(node, "PartName") === "/word/numbering.xml" && attr(node, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"));
  const result = paragraphs(parts);
  assert.deepEqual(result.map(item => item.text), ["Before", "Alpha", "Beta", "Gamma", "After"]);
  assert.deepEqual(result.map(item => item.label), [undefined, ...labels, undefined]);
  assert.equal(result[2]!.id, result[3]!.id, "continuing items share a numbering instance");
  assert.equal(new Set(result.slice(1, 4).map(item => item.id)).size, restart ? 2 : 1);
  const xml = decode(parts.get("word/document.xml")), position = xml.indexOf("Gamma");
  const start = xml.lastIndexOf("<w:p>", position), end = xml.indexOf("</w:p>", position) + 6;
  const appendedXml = xml.slice(start, end).replace("Gamma", "Delta");
  parts.set("word/document.xml", encode(xml.slice(0, end) + appendedXml + xml.slice(end)));
  assert.deepEqual(paragraphs(parts).map(item => item.label), [undefined, ...labels, appended, undefined]);
  // Reopen the edited package through the public conversion route too.
  const files = new Map([["/edited.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const reread = runSofficeCliSync(["--convert-to", "txt", "/edited.docx"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  assert.ok(decode(files.get("/edited.txt")).includes(`${appended} Delta`), decode(files.get("/edited.txt")));
});

it("keeps nested counters, unnumbered continuations, sibling scopes and text order", async () => {
  const parts = await convert('<p>Before</p><ol><li>Alpha<ol><li>ChildOne</li><li>ChildTwo</li></ol>Tail</li><li>Beta</li><li>Gamma</li></ol><p>After</p><ol><li>Restart</li></ol>');
  const result = paragraphs(parts);
  assert.deepEqual(result.map(item => item.text), ["Before", "Alpha", "ChildOne", "ChildTwo", "Tail", "Beta", "Gamma", "After", "Restart"]);
  assert.deepEqual(result.map(item => item.label), [undefined, "1.", "1.", "2.", undefined, "2.", "3.", undefined, "1."]);
  assert.deepEqual(result.map(item => item.level), [undefined, "0", "1", "1", undefined, "0", "0", undefined, "0"]);
  assert.equal(result[1]!.id, result[6]!.id);
  assert.notEqual(result[1]!.id, result[8]!.id);
  const numbered = [...elements(parseXml(decode(parts.get("word/document.xml"))))].filter(node => node.localName === "p" && child(child(node, "pPr"), "numPr"));
  assert.deepEqual(numbered.map(node => attr(child(child(node, "pPr"), "ind"), "left")), ["709", "1418", "1418", "709", "709", "709"]);
  assert.ok(numbered.every(node => attr(child(child(node, "pPr"), "ind"), "hanging") === "283"));
});

// Recorded WASM bullet exports use U+F0B7 in Symbol. The glyph is a bullet;
// its PDF extraction need not equal the Unicode bullet used by HTML/TXT.
for (const nested of [false, true]) it(`exports editable HTML DOCX bullets${nested ? " with nested items" : ""}`, async () => {
  const html = `<p>Before</p><ul><li>Alpha${nested ? "<ul><li>ChildOne</li><li>ChildTwo</li></ul>Tail" : ""}</li><li>Beta</li><li>Gamma</li></ul><p>After</p><ul><li>Sibling</li></ul>`;
  const parts = await convert(html), result = paragraphs(parts);
  const texts = ["Before", "Alpha", ...(nested ? ["ChildOne", "ChildTwo", "Tail"] : []), "Beta", "Gamma", "After", "Sibling"];
  assert.deepEqual(result.map(item => item.text), texts, "item text never includes a literal label");
  assert.deepEqual(result.map(item => item.label), texts.map(text => ["Before", "Tail", "After"].includes(text) ? undefined : "\uf0b7"));
  assert.deepEqual(result.map(item => item.level), texts.map(text => ["Before", "Tail", "After"].includes(text) ? undefined : text.startsWith("Child") ? "1" : "0"));
  assert.equal(result[1]!.id, result.find(item => item.text === "Gamma")!.id);
  assert.notEqual(result[1]!.id, result.at(-1)!.id, "sibling lists have independent ownership");
  const numbering = parseXml(decode(parts.get("word/numbering.xml")));
  for (const level of [...elements(numbering)].filter(node => node.localName === "lvl")) {
    assert.equal(attr(child(level, "numFmt"), "val"), "bullet");
    assert.equal(attr(child(level, "lvlText"), "val"), "\uf0b7");
    const font = child(child(level, "rPr"), "rFonts");
    assert.equal(attr(font, "ascii"), "Symbol");
    assert.equal(attr(font, "hAnsi"), "Symbol");
  }
  const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels")));
  assert.ok(relationships.children.some(node => attr(node, "Target") === "numbering.xml" && attr(node, "Type")?.endsWith("/numbering")));
  assert.ok(parseXml(decode(parts.get("[Content_Types].xml"))).children.some(node => attr(node, "PartName") === "/word/numbering.xml"));
  const xml = decode(parts.get("word/document.xml")), position = xml.indexOf("Gamma");
  const start = xml.lastIndexOf("<w:p>", position), end = xml.indexOf("</w:p>", position) + 6;
  parts.set("word/document.xml", encode(xml.slice(0, end) + xml.slice(start, end).replace("Gamma", "Delta") + xml.slice(end)));
  assert.equal(paragraphs(parts).find(item => item.text === "Delta")!.label, "\uf0b7");
  const files = new Map([["/edited.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const reread = runSofficeCliSync(["--convert-to", "pdf", "/edited.docx"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const pdf = PdfDocument.load(files.get("/edited.pdf")!);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const bullets = glyphs.filter(glyph => glyph.unicode === "•" || glyph.unicode === "\uf0b7");
  assert.equal(bullets.length, nested ? 7 : 5);
  assert.ok(bullets.every(glyph => glyph.fontName === "OpenSymbol" && glyph.outline?.segments.length), "bullets resolve to visible symbol-font outlines");
  const delta = glyphs.find(glyph => glyph.unicode === "D")!;
  assert.ok(bullets.some(glyph => glyph.baselineY === delta.baselineY && glyph.matrix[4] < delta.matrix[4]), "the added Delta gets its own bullet");
  // Noneditable destinations continue to receive their existing literal labels.
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.map(block => block.text), texts.map(text => ["Before", "Tail", "After"].includes(text) ? text : `• ${text}`));
});

it("keeps mixed bullet/numbered levels, empty bullet items and formatted continuations editable", async () => {
  const parts = await convert('<ul><li></li><li><p id="target"><b>Alpha</b></p><p>Continuation</p><ol start="7"><li>Child</li></ol>Tail</li><li><a href="#target">Beta</a></li></ul><ol><li>Number<ul><li>Bullet</li></ul></li></ol>');
  const result = paragraphs(parts);
  assert.deepEqual(result.map(item => item.text), ["", "Alpha", "Continuation", "Child", "Tail", "Beta", "Number", "Bullet"]);
  assert.deepEqual(result.map(item => item.label), ["\uf0b7", "\uf0b7", undefined, "7.", undefined, "\uf0b7", "1.", "\uf0b7"]);
  assert.deepEqual(result.map(item => item.level), ["0", "0", undefined, "1", undefined, "0", "0", "1"]);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.ok(nodes.some(node => node.localName === "r" && child(child(node, "rPr"), "b") && child(node, "t")?.text === "Alpha"));
  assert.ok(nodes.some(node => node.localName === "bookmarkStart" && attr(node, "name") === "target"));
  assert.ok(nodes.some(node => node.localName === "hyperlink" && attr(node, "anchor") === "target"));
});

it("preserves inline formatting and bookmarks without literal label offsets", async () => {
  const parts = await convert('<ol start="7"><li><p id="target"><b>Alpha</b> &amp; <i>Beta</i></p><p>Continuation</p></li><li><a href="#target">Gamma</a></li></ol>');
  assert.deepEqual(paragraphs(parts).map(({text, label}) => ({text, label})), [
    {text: "Alpha & Beta", label: "7."}, {text: "Continuation", label: undefined}, {text: "Gamma", label: "8."}
  ]);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.ok(nodes.some(node => node.localName === "bookmarkStart" && attr(node, "name") === "target"));
  assert.ok(nodes.some(node => node.localName === "hyperlink" && attr(node, "anchor") === "target"));
  for (const [property, text] of [["b", "Alpha"], ["i", "Beta"]]) {
    assert.ok(nodes.some(node => node.localName === "r" && child(child(node, "rPr"), property!) && child(node, "t")?.text === text));
  }
});

it("leaves ordinary paragraphs unnumbered", async () => {
  const parts = await convert("<p>Before</p><p>Alpha</p><p>Beta</p><p>Gamma</p><p>After</p>");
  assert.equal(parts.has("word/numbering.xml"), false);
  assert.ok(paragraphs(parts).every(item => item.id === undefined));
});

for (const [type, labels] of [["I", ["III.", "IV."]], ["i", ["iii.", "iv."]], ["a", ["c.", "d."]]] as const)
  it(`preserves HTML ${type} numbering through DOCX`, async () => {
    assert.deepEqual(paragraphs(await convert(`<ol type="${type}" start="3"><li>Alpha<li>Beta</ol>`)).map(item => item.label), labels);
  });

it("counts empty items and independently restarts child lists without consuming continuations", async () => {
  const result = paragraphs(await convert('<ol><li></li><li>Alpha<ol start="7"><li>Child<li value="12">Restart</ol>Tail<li>Beta<ol><li>Child</ol><p>End</p></li></ol>'));
  assert.deepEqual(result.map(item => item.text), ["", "Alpha", "Child", "Restart", "Tail", "Beta", "Child", "End"]);
  assert.deepEqual(result.map(item => item.label), ["1.", "2.", "7.", "12.", undefined, "3.", "1.", undefined]);
  assert.deepEqual(result.map(item => item.level), ["0", "0", "1", "1", undefined, "0", "1", undefined]);
});

for (const [name, html] of [
  ["nesting", "<ol><li>".repeat(10) + "Deep" + "</li></ol>".repeat(10)],
  ["bullet nesting", "<ul><li>".repeat(10) + "Deep" + "</li></ul>".repeat(10)],
  ["counter", '<ol start="9999999999999999999"><li>Large</li></ol>'],
]) it(`rejects unsupported HTML DOCX ${name} before replacing output`, async () => {
  const input = encode(html!), previous = encode("previous DOCX");
  const files = new Map([["/list.html", input], ["/list.docx", previous]]);
  const result = runSofficeCliSync(["--convert-to", "docx", "/list.html"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("HTML DOCX"), result.stderr);
  assert.deepEqual(files.get("/list.html"), input);
  assert.deepEqual(files.get("/list.docx"), previous);
});

for (const mode of ["cancel", "output limit"] as const) for (const tag of ["ol", "ul"]) it(`preserves HTML ${tag} source and previous DOCX on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(`<${tag} start="7"><li>Alpha</li><li>Beta</li></${tag}>`), previous = encode("previous DOCX");
  try {
    await writeFuseFile(fs, "/list.html", input);
    await writeFuseFile(fs, "/list.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/list.html"], {filesystem: fs,
      signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/list.docx"), previous);
  } finally {await fs.destroy();}
});
