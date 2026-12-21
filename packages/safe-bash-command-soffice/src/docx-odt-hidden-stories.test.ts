import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, context: "header" | "footer" | "cell") {
  const parts = readZipArchiveEntries(output);
  const nodes = ["content.xml", "styles.xml"].flatMap(path => [...elements(parseXml(decode(parts.get(path)), {retainContent: true}))]);
  const root = nodes.find(node => node.localName === (context === "cell" ? "table-cell" : context))!;
  assert.ok(root);
  const styles = nodes.filter(node => node.localName === "style");
  const hidden = [...elements(root)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).filter(span => {
    let display: string | undefined;
    for (let owner: XmlElement | undefined = span; owner && display === undefined; owner = nodes.find(node => node.children.includes(owner!))) {
      for (let style = styles.find(style => attr(style, "name") === attr(owner!, "style-name")); style && display === undefined;
        style = styles.find(parent => attr(parent, "name") === attr(style!, "parent-style-name"))) {
        const properties = style.children.find(node => node.localName === "text-properties");
        display = properties && attr(properties, "display");
      }
    }
    return display === "none";
  });
  return {text: text(root), hidden: hidden.map(text).join("")};
}
function document(context: "header" | "footer" | "cell", mode: string): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = mode.startsWith("paragraph"), character = mode.startsWith("character");
  const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const content = `<w:p><w:pPr>${paragraph ? '<w:pStyle w:val="ParagraphChild"/>' : ""}</w:pPr>` +
    run("Before ", '<w:vanish w:val="0"/>') +
    run("HiddenProbe", (character ? '<w:rStyle w:val="CharacterChild"/>' : "") + (mode === "direct" ? '<w:vanish w:val="1"/>' : mode.endsWith("reset") ? '<w:vanish w:val="0"/>' : "")) +
    run(" After", '<w:vanish w:val="0"/>') + "</w:p>";
  const cell = context === "cell";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${cell ? `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>` : `<w:p>${run("Body")}</w:p>`}<w:sectPr>${cell ? "" : `<w:${context}Reference w:type="default" r:id="story"/>`}</w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${["paragraph", "character"].map(kind => {
      const name = kind === "paragraph" ? "Paragraph" : "Character";
      return `<w:style w:type="${kind}" w:styleId="${name}Base"><w:name w:val="${name}Base"/><w:rPr><w:vanish w:val="1"/></w:rPr></w:style><w:style w:type="${kind}" w:styleId="${name}Child"><w:name w:val="${name}Child"/><w:basedOn w:val="${name}Base"/></w:style>`;
    }).join("")}</w:styles>`),
    ...cell ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${context}" Target="${context}.xml"/></Relationships>`),
      [`word/${context}.xml`]: encode(`<w:${context === "header" ? "hdr" : "ftr"} ${ns}>${content}</w:${context === "header" ? "hdr" : "ftr"}>`)
    }
  });
}

// Recorded LibreOffice WASM 2.7.2 controls retain the full story, with only
// HiddenProbe hidden for direct, paragraph-parent and character-parent cases.
for (const context of ["header", "footer", "cell"] as const)
for (const mode of ["plain", "direct", "paragraph-parent", "character-parent", "paragraph-reset", "character-reset"])
it(`retains editable hidden ${context} text and reversible visibility (${mode})`, async () => {
  const input = document(context, mode), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!, hidden = mode !== "plain" && !mode.endsWith("reset");
  assert.deepEqual(inspect(output, context), {text: "Before HiddenProbe After", hidden: hidden ? "HiddenProbe" : ""});
  assert.deepEqual(files.get("/source.docx"), original);
  for (const source of ["docx", "odt", "revealed"] as const) {
    const parts = Object.fromEntries(readZipArchiveEntries(output));
    if (source === "revealed") for (const path of ["content.xml", "styles.xml"])
      parts[path] = encode(decode(parts[path]).replaceAll(' text:display="none"', ""));
    const fs = createMemoryFuseFileSystem();
    try {
      const path = source === "docx" ? "/converted.docx" : "/converted.odt";
      await writeFuseFile(fs, path, source === "docx" ? input : createStoredZipArchive(parts));
      let diagnostic = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", path], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const visible = PdfDocument.load(await readFuseFile(fs, "/converted.pdf")).extractText();
      assert.ok(visible.includes("Before"), visible);
      assert.ok(visible.includes("After"), visible);
      assert.equal(visible.includes("HiddenProbe"), source === "revealed" || !hidden, `${source}: ${visible}`);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
});

for (const kind of ["header", "footer"] as const)
it(`restores nested visible spans and skips hidden story controls when rereading ${kind}`, async () => {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
      <style:style style:name="Hidden" style:family="text"><style:text-properties text:display="none"/></style:style>
      <style:style style:name="Child" style:family="text" style:parent-style-name="Hidden"/>
      <style:style style:name="Visible" style:family="text"><style:text-properties text:display="true"/></style:style>
      <style:style style:name="HiddenParagraph" style:family="paragraph"><style:text-properties text:display="none"/></style:style>
      </office:styles><office:master-styles><style:master-page style:name="Standard"><style:${kind}>
      <text:p>A<text:span text:style-name="Child">HIDDEN<text:span>INHERITED</text:span><text:tab/><text:s/><text:line-break/><text:page-number>1</text:page-number><text:page-count>1</text:page-count><text:span text:style-name="Visible">B</text:span>HIDDEN AGAIN</text:span>C<text:span text:style-name="Hidden"/>D</text:p>
      <text:p text:style-name="HiddenParagraph">HIDDEN PARAGRAPH<text:span text:style-name="Visible">E</text:span>HIDDEN TAIL</text:p>
      </style:${kind}></style:master-page></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.odt", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const visible = PdfDocument.load(await readFuseFile(fs, "/source.pdf")).extractText();
    assert.equal(visible.split("\n").filter(Boolean).sort().join("|"), ["ABCD", "Body", "E"].sort().join("|"));
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps hidden story content bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("header", "direct"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text:display="none"')) {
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
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt"), "header"), {text: "Before HiddenProbe After", hidden: "HiddenProbe"});
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
