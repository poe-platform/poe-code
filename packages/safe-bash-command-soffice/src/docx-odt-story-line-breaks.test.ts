import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const alignments = ["left", "center", "right"];
function input(paragraphs: string[], properties = "", lineBreak = "<w:br/>") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const story = paragraphs.map((value, index) => `<w:p><w:pPr><w:jc w:val="${alignments[index % alignments.length]}"/></w:pPr>${value ? `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value.replaceAll("\n", `</w:t>${lineBreak}<w:t xml:space="preserve">`).replaceAll("\t", "</w:t><w:tab/><w:t>")}</w:t></w:r>` : ""}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${story}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${story}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, paragraphs: string[]) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  for (const kind of ["header", "footer"]) {
    const story = styles.find(node => node.localName === kind);
    assert.ok(story);
    const actual = story.children.filter(node => node.localName === "p");
    assert.deepEqual(actual.map(text), paragraphs.length ? paragraphs : [""], kind);
    assert.equal([...elements(story)].filter(node => node.localName === "line-break").length,
      paragraphs.reduce((count, paragraph) => count + paragraph.split("\n").length - 1, 0), kind);
    if (paragraphs.length) assert.deepEqual(actual.map(paragraph => {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
      assert.ok(style);
      return attr(style.children.find(node => node.localName === "paragraph-properties")!, "text-align");
    }), paragraphs.map((_, index) => alignments[index % alignments.length]), kind);
  }
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["Body"]);
}

// Recorded LibreOffice WASM 2.7.2: First/Second in separate paragraphs emits
// zero text:line-break elements; one paragraph with w:br emits exactly one.
// Both reference rereads have a 12.65pt First/Second baseline interval.
for (const paragraphs of [[], [""], ["First"], ["First", "Second"], ["First\nSecond"], ["First\n"], ["\n"], ["", "First", "", "Second", ""], [" First \t\nSecond  \n", ""]]) {
  for (const properties of ["", '<w:b w:val="0"/><w:i w:val="0"/>']) {
    it(`keeps only authored story line breaks ${JSON.stringify(paragraphs)} (explicit defaults ${!!properties})`, async () => {
      const source = input(paragraphs, properties), original = source.slice(), files = new Map([["/source.docx", source]]);
      const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(source, original);
      inspect(files.get("/source.odt")!, paragraphs);
    });
  }
}

for (const lineBreak of ['<w:br w:type="textWrapping"/>', "<w:cr/>"])
  it(`preserves an explicit trailing ${lineBreak} in both stories`, async () => {
    const paragraphs = ["First\nSecond\n"], files = new Map([["/source.docx", input(paragraphs, "", lineBreak)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, paragraphs);
  });

const mixed = ["First\nSecond\n", "", "Bold11\nTail", ""];
function mixedInput() {
  const parts = readZipArchiveEntries(input(mixed, "<w:b/>"));
  for (const kind of ["header", "footer"]) parts.set(`word/${kind}.xml`, encode(decode(parts.get(`word/${kind}.xml`))
    .replace("Bold11", 'Bold</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:r><w:rPr><w:i/></w:rPr><w:t>')));
  return createStoredZipArchive(Object.fromEntries(parts));
}
for (const route of ["file", "command"] as const) it(`preserves mixed stories through ${route} with bounded output and cleanup`, async () => {
  const fs = createMemoryFuseFileSystem(), source = mixedInput();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, stream: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of stream) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0); assert.ok(chunks);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    const output = await readFuseFile(fs, "/source.odt");
    inspect(output, mixed);
    const styles = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml")), {retainContent: true}))];
    for (const kind of ["header", "footer"]) {
      const story = [...elements(styles.find(node => node.localName === kind)!)];
      assert.equal(story.filter(node => node.localName === "page-number").length, 1);
      assert.equal(story.filter(node => node.localName === "page-count").length, 1);
      for (const [value, property] of [["Bold", "font-weight"], ["Tail", "font-style"]]) {
        const span = story.find(node => node.localName === "span" && text(node).includes(value!));
        assert.ok(span);
        const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
        assert.ok(style);
        assert.equal(attr(style.children.find(node => node.localName === "text-properties")!, property!), value === "Bold" ? "bold" : "italic");
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves story source and existing output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = mixedInput(), sentinel = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", sentinel);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), sentinel);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
