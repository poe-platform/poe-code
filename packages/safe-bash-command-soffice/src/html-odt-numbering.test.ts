import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function xmlText(node: XmlElement): string {
  return node.content.map(part => part.kind === "element" ? xmlText(part) : part.kind === "text" ? part.text : "").join("");
}
async function convert(html: string) {
  const fs = createMemoryFuseFileSystem(), input = encode(html);
  try {
    await writeFuseFile(fs, "/list.html", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/list.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    return readZipArchiveEntries(await readFuseFile(fs, "/output/list.odt"));
  } finally {await fs.destroy();}
}
async function labels(parts: Map<string, Uint8Array>) {
  const files = new Map([["/edited.odt", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/edited.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const text = decode(files.get("/edited.txt"));
  const synchronous = runSofficeCliSync(["--convert-to", "txt", "/edited.odt"], files);
  assert.equal(synchronous.exitCode, 0, synchronous.stderr);
  assert.equal(decode(files.get("/edited.txt")), text);
  return text.trim().split("\n").map(line => line.trim());
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports and independent
// edits: clone Gamma's list item, replace its text with Delta, then reopen.
for (const [name, attributes, restart, expected, appended, format, starts] of [
  ["decimal", "", "", ["1. Alpha", "2. Beta", "3. Gamma"], "4. Delta", "1", ["1"]],
  ["start seven", 'start="7"', "", ["7. Alpha", "8. Beta", "9. Gamma"], "10. Delta", "1", ["7"]],
  ["upper alphabet", 'type="A" start="3"', "", ["C. Alpha", "D. Beta", "E. Gamma"], "F. Delta", "A", ["3"]],
  ["item restart", "", 'value="7"', ["1. Alpha", "7. Beta", "8. Gamma"], "9. Delta", "1", ["1", "7"]],
  ["bullets", "", "", ["• Alpha", "• Beta", "• Gamma"], "• Delta", "•", []],
] as const) it(`exports editable HTML ODT lists and labels an appended item: ${name}`, async () => {
  const tag = format === "•" ? "ul" : "ol";
  const parts = await convert(`<p>Before</p><${tag} ${attributes}><li>Alpha</li><li ${restart}>Beta</li><li>Gamma</li></${tag}><p>After</p>`);
  const xml = decode(parts.get("content.xml")), nodes = [...elements(parseXml(xml))];
  assert.equal(nodes.filter(node => node.name === "text:list-item").length, 3);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(xmlText), ["Before", "Alpha", "Beta", "Gamma", "After"]);
  const rules = nodes.filter(node => node.name === `text:list-level-style-${tag === "ul" ? "bullet" : "number"}`);
  assert.equal(rules.length, tag === "ul" ? 1 : starts.length);
  if (tag === "ol") assert.deepEqual(rules.map(rule => attr(rule, "start-value")), starts);
  assert.ok(rules.every(rule => attr(rule, tag === "ul" ? "bullet-char" : "num-format") === format && attr(rule, "level") === "1"));
  assert.deepEqual(await labels(parts), ["Before", ...expected, "After"]);
  const position = xml.indexOf("Gamma"), start = xml.lastIndexOf("<text:list-item", position), end = xml.indexOf("</text:list-item>", position) + "</text:list-item>".length;
  assert.ok(start >= 0);
  parts.set("content.xml", encode(xml.slice(0, end) + xml.slice(start, end).replace("Gamma", "Delta") + xml.slice(end)));
  assert.deepEqual(await labels(parts), ["Before", ...expected, appended, "After"]);
  if (tag === "ul") {
    const files = new Map([["/edited.odt", createStoredZipArchive(Object.fromEntries(parts))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/edited.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/edited.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const bullets = glyphs.filter(glyph => glyph.unicode === "•"), delta = glyphs.find(glyph => glyph.unicode === "D")!;
    assert.equal(bullets.length, 4);
    assert.ok(bullets.every(glyph => glyph.outline?.segments.length));
    assert.ok(bullets.some(glyph => glyph.baselineY === delta.baselineY && glyph.matrix[4] < delta.matrix[4]));
  }
});

for (const tag of ["ol", "ul"] as const) it(`preserves nested ${tag} item ownership, non-counted Tail and sibling list scope`, async () => {
  const parts = await convert(`<p>Before</p><${tag}><li>Alpha<${tag}><li>ChildOne</li><li>ChildTwo</li></${tag}>Tail</li><li>Beta</li><li>Gamma</li></${tag}><p>After</p><${tag}><li>Sibling</li></${tag}>`);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const lists = nodes.filter(node => node.name === "text:list");
  assert.equal(lists.length, 3);
  // Paragraph margins can introduce a section wrapper in the HTML bridge.
  const item = lists[0]!.children[0]!.children.flatMap(node => node.name === "text:section" ? node.children : [node]);
  assert.deepEqual(item.map(node => node.name), ["text:p", "text:list", "text:p"]);
  assert.equal(xmlText(item[0]!), "Alpha");
  assert.equal(xmlText(item[2]!), "Tail");
  assert.deepEqual(nodes.filter(node => node.name === `text:list-level-style-${tag === "ul" ? "bullet" : "number"}`).map(node => attr(node, "level")), ["1", "2", "1"]);
  if (tag === "ul") assert.ok(nodes.filter(node => node.name === "text:list-level-style-bullet").every(node => attr(node, "bullet-char") === "•"));
  // TXT normalizes bullets by depth; the editable ODT rules retain round bullets.
  assert.deepEqual(await labels(parts), tag === "ul"
    ? ["Before", "• Alpha", "◦ ChildOne", "◦ ChildTwo", "Tail", "• Beta", "• Gamma", "After", "• Sibling"]
    : ["Before", "1. Alpha", "1. ChildOne", "2. ChildTwo", "Tail", "2. Beta", "3. Gamma", "After", "1. Sibling"]);
});

it("keeps language, inline styles and continuation paragraphs inside the item", async () => {
  const parts = await convert('<ol start="7"><li><p lang="pl"><b style="font-family:Courier New">Alpha</b> &amp; <i>Beta</i></p><p>Continuation</p></li><li>Gamma</li></ol>');
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  assert.equal(nodes.filter(node => node.name === "text:list-item").length, 2);
  assert.ok(nodes.some(node => node.name === "style:text-properties" && attr(node, "language") === "pl"));
  assert.ok(nodes.some(node => node.name === "style:font-face" && attr(node, "font-family") === "Courier New"));
  assert.ok(nodes.some(node => node.name === "style:text-properties" && attr(node, "font-weight") === "bold"));
  assert.ok(nodes.some(node => node.name === "style:text-properties" && attr(node, "font-style") === "italic"));
  assert.deepEqual(await labels(parts), ["7. Alpha & Beta", "Continuation", "8. Gamma"]);
});

it("merges successive default child lists into one editable ODT list", async () => {
  const parts = await convert('<ol><li>Alpha<ol><li value="7">ChildOne</li><li>ChildTwo</li></ol>' +
    '<ol><li>ChildThree</li><li>ChildFour</li></ol></li><li>Beta</li></ol>');
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const lists = nodes.filter(node => node.name === "text:list");
  assert.equal(lists.length, 2);
  assert.equal(lists[1]!.children.filter(node => node.name === "text:list-item").length, 4);
  assert.deepEqual(await labels(parts), ["1. Alpha", "7. ChildOne", "8. ChildTwo", "9. ChildThree", "10. ChildFour", "2. Beta"]);
});

it("keeps plain paragraphs and literal bullets outside lists", async () => {
  const parts = await convert('<p>Before</p><p>Alpha</p><p>• Literal</p><p>After</p>');
  assert.equal([...elements(parseXml(decode(parts.get("content.xml"))))].some(node => node.name === "text:list"), false);
  assert.deepEqual(await labels(parts), ["Before", "Alpha", "• Literal", "After"]);
});

for (const failure of ["output limit", "cancel"] as const) it(`keeps mixed HTML ODT lists atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode('<ol start="7"><li>Alpha<ul><li>Child</li></ul></li><li>Beta</li></ol>'), previous = encode("previous ODT");
  try {
    await writeFuseFile(fs, "/list.html", input); await writeFuseFile(fs, "/list.odt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/list.html"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(fs, "/list.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/list.odt"), previous);
  } finally {await fs.destroy();}
});

it("counts empty items and resumes parents after independently restarted child lists", async () => {
  const parts = await convert('<ol><li></li><li>Alpha<ol start="7"><li>Child<li value="12">Restart</ol>Tail<li>Beta<ol><li>Child</ol><p>End</p></li></ol>');
  assert.deepEqual(await labels(parts), ["1.", "2. Alpha", "7. Child", "12. Restart", "Tail", "3. Beta", "1. Child", "End"]);
});

it("retains empty bullet items and mixed list ancestry without counting continuation paragraphs", async () => {
  const parts = await convert('<ul><li></li><li>Alpha<ol start="7"><li>Child<ul><li>Grandchild</li></ul>Child tail</li><li>Next</li></ol><p>Tail</p></li><li>Beta</li></ul><ol><li>Sibling</li></ol><ul><li>Last</li></ul>');
  const nodes = [...elements(parseXml(decode(parts.get("content.xml"))))];
  assert.equal(nodes.filter(node => node.name === "text:list-item").length, 8);
  assert.deepEqual(await labels(parts), ["•", "• Alpha", "7. Child", "▪ Grandchild", "Child tail", "8. Next", "Tail", "• Beta", "1. Sibling", "• Last"]);
});

for (const [type, expected] of [["I", ["III. Alpha", "IV. Beta"]], ["i", ["iii. Alpha", "iv. Beta"]], ["a", ["c. Alpha", "d. Beta"]]] as const)
  it(`preserves HTML ${type} numbering in ODT`, async () => {
    assert.deepEqual(await labels(await convert(`<ol type="${type}" start="3"><li>Alpha<li>Beta</ol>`)), expected);
  });

for (const [name, html] of [
  ["nesting", "<ol><li>".repeat(65) + "Deep" + "</li></ol>".repeat(65)],
  ["bullet nesting", "<ul><li>".repeat(65) + "Deep" + "</li></ul>".repeat(65)],
  ["counter", '<ol start="9999999999999999999"><li>Large</li></ol>'],
]) it(`rejects unsupported HTML ODT ${name} before replacing output`, async () => {
  const input = encode(html!), previous = encode("previous ODT");
  const files = new Map([["/list.html", input], ["/list.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/list.html"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("HTML ODT"), result.stderr);
  assert.deepEqual(files.get("/list.html"), input);
  assert.deepEqual(files.get("/list.odt"), previous);
});
