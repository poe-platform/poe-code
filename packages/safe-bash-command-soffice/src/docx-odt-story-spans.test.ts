import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {encodePng} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "line-break") return "\n";
  if (node.localName === "tab") return "\t";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (content: string, properties = '<w:sz w:val="22"/>') => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${properties}</w:rPr>${content}</w:r>`;
const words = (value: string, properties?: string) => run(`<w:t xml:space="preserve">${value}</w:t>`, properties);
const paragraph = (content: string, spacing = '<w:spacing w:line="480" w:lineRule="auto"/>') => `<w:p><w:pPr><w:pStyle w:val="Child"/>${spacing}</w:pPr>${content}</w:p>`;
function source(story = paragraph(words("Alpha") + run("<w:br/>") + words("Beta"))) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>BODY</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, expected: string[][]) {
  const entries = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind)!;
    const paragraphs = story.children.filter(node => node.localName === "p");
    assert.deepEqual(paragraphs.map(node => node.children.map(text)), expected, kind);
    for (const node of paragraphs) {
      const style = styles.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
      const parent = styles.find(node => node.localName === "style" && attr(node, "name") === attr(style, "parent-style-name"))!;
      assert.equal(attr(parent.children.find(child => child.localName === "text-properties")!, "font-size"), "12pt", "paragraph sizing stays independent of 11pt runs");
    }
  }
  assert.equal(text(parseXml(decode(entries.get("content.xml")), {retainContent: true})).trim(), "BODY");
  return styles;
}

// Property-preserving span merges restore recorded LibreOffice WASM line metrics,
// including trailing breaks. Exact/minimum/reset controls retain their spacing.
for (const [rule, line] of [["auto", 276], ["auto", 285], ["auto", 360], ["auto", 480], ["exact", 400], ["atLeast", 400], ["auto", 240], ["inherited", 480]] as const) {
  it(`coalesces equivalent story text and breaks (${rule} ${line})`, async () => {
    const spacing = rule === "inherited" ? "" : `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
    const input = source(paragraph(words("Alpha") + run("<w:br/>") + words("Beta"), spacing) + paragraph(words("Trailing") + run("<w:br/>"), spacing));
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const styles = inspect(files.get("/source.odt")!, [["Alpha\nBeta"], ["Trailing\n"]]);
    const property = rule === "atLeast" ? "line-height-at-least" : "line-height";
    const value = rule === "exact" || rule === "atLeast" ? `${line / 20}pt` : `${Math.trunc(line * 100 / 240)}%`;
    for (const node of styles.filter(node => node.localName === "p")) {
      const style = styles.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!;
      assert.equal(attr(style.children.find(child => child.localName === "paragraph-properties")!, property), value);
    }
    assert.deepEqual(input, original);
  });
}

for (const [name, properties, attribute, value] of [
  ["size", '<w:sz w:val="36"/>', "font-size", "18pt"],
  ["color", '<w:sz w:val="22"/><w:color w:val="CC2211"/>', "color", "#cc2211"],
  ["family", '<w:sz w:val="22"/><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>', "font-family", "Courier New"],
  ["italic", '<w:sz w:val="22"/><w:i/>', "font-style", "italic"],
  ["bold", '<w:sz w:val="22"/><w:b/>', "font-weight", "bold"],
  ["underline", '<w:sz w:val="22"/><w:u w:val="double"/>', "text-underline-type", "double"],
  ["strike", '<w:sz w:val="22"/><w:strike/>', "text-line-through-style", "solid"]
] as const) it(`preserves actual ${name} boundaries around story breaks`, async () => {
  const input = source(paragraph(words("Alpha") + run("<w:br/>") + words("Beta", properties) + words("Gamma")));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const styles = inspect(files.get("/source.odt")!, [["Alpha\n", "Beta", "Gamma"]]);
  for (const beta of styles.filter(node => node.localName === "span" && text(node) === "Beta")) {
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(beta, "style-name"))!;
    assert.equal(attr(style.children[0]!, attribute), value);
  }
});

it("ends equivalent spans at fields and paragraph boundaries while preserving whitespace", async () => {
  const input = source(paragraph(words("Alpha") + run("<w:br/>") + '<w:fldSimple w:instr="PAGE"/>' + words("Beta") + run("<w:br/>") + '<w:fldSimple w:instr="NUMPAGES"/>' + words("Gamma")) + paragraph(words(" A  ") + run("<w:tab/><w:br/>") + words("B ")));
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/source.docx"], files)).exitCode, 0);
  const styles = inspect(files.get("/source.odt")!, [["Alpha\n", "1", "Beta\n", "1", "Gamma"], [" A  \t\nB "]]);
  for (const story of styles.filter(node => node.localName === "header" || node.localName === "footer")) {
    assert.deepEqual(story.children[0]!.children.map(node => node.localName), ["span", "page-number", "span", "page-count", "span"]);
  }
});

it("ends story spans at pictures and tables and coalesces each table cell independently", async () => {
  const picture = '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:extent cx="127000" cy="127000"/><a:graphic><a:graphicData><a:blip r:embed="picture"/></a:graphicData></a:graphic></wp:inline></w:drawing>';
  const content = words("Alpha") + run("<w:br/>") + words("Beta");
  const table = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${[1, 2].map(() => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(content)}</w:tc>`).join("")}</w:tr></w:tbl>`;
  const entries = readZipArchiveEntries(source(paragraph(content) + table + paragraph(content + run(picture) + content)));
  const png = encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)});
  entries.set("word/media/image.png", png);
  for (const kind of ["header", "footer"]) entries.set(`word/_rels/${kind}.xml.rels`, encode('<Relationships><Relationship Id="picture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/></Relationships>'));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!);
  const styles = [...elements(parseXml(decode(output.get("styles.xml")), {retainContent: true}))];
  for (const story of styles.filter(node => node.localName === "header" || node.localName === "footer")) {
    assert.deepEqual(story.children.filter(node => node.localName === "p" && text(node)).map(node => node.children.map(child => child.localName)), [["span"], ["span", "frame", "span"]]);
    const cells = [...elements(story)].filter(node => node.localName === "table-cell");
    assert.equal(cells.length, 2);
    for (const cell of cells) assert.deepEqual(cell.children.map(node => node.children.map(text)), [["Alpha\nBeta"]]);
    const image = [...elements(story)].find(node => node.localName === "image")!;
    assert.deepEqual(output.get(attr(image, "href")!), png);
  }
  assert.deepEqual(input, original);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps coalesced story output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:line-break/>")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), [["Alpha\nBeta"]]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
