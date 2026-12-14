import assert from "node:assert/strict";
import {it} from "node:test";
import {encodePng} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
function source(family: string, kind: "literal" | "theme" | "style" | "absent" = "literal") {
  const run = (text: string) => `<w:p><w:r><w:rPr>${font("Arial")}<w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${run("Before")}<w:p/><w:p><w:r><w:drawing><wp:inline><wp:extent cx="609600" cy="304800"/><a:blip r:embed="pic"/></wp:inline></w:drawing></w:r></w:p>${run("After")}<w:sectPr/></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${kind === "absent" ? "" : kind === "theme" ? '<w:rFonts w:hAnsiTheme="minorHAnsi"/>' : font(kind === "style" ? "Arial" : family)}<w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>${kind === "style" ? `<w:style w:type="paragraph" w:styleId="Base"><w:rPr>${font(family)}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:basedOn w:val="Base"/></w:style>` : ""}</w:styles>`),
    "word/theme/theme1.xml": encode(`<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Theme"><a:minorFont><a:latin typeface="${family}"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255)})
  });
}
function inspect(output: Uint8Array, input: Uint8Array, family: string) {
  const entries = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  const defaults = styles.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph")!;
  const properties = defaults.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "font-family"), family);
  assert.equal(attr(properties, "font-size"), "11pt");
  const content = [...elements(parseXml(decode(entries.get("content.xml"))))];
  const paragraphs = content.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, 4);
  assert.equal(paragraphs[1]!.text, "");
  assert.equal(paragraphs[2]!.text, "");
  for (const paragraph of paragraphs.slice(1, 3)) {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"));
    assert.equal(style?.children.find(node => node.localName === "text-properties")?.attributes.find(attribute => attribute.localName === "font-family"), undefined);
  }
  const spans = content.filter(node => node.localName === "span" && node.text);
  assert.deepEqual(spans.map(node => node.text), ["Before", "After"]);
  for (const span of spans) {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
  }
  const frame = content.find(node => node.localName === "frame")!;
  assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
  assert.equal(attr(frame, "anchor-type"), "as-char");
  const image = frame.children.find(node => node.localName === "image")!;
  assert.deepEqual(entries.get(attr(image, "href")!), readZipArchiveEntries(input).get("word/media/pic.png"));
}
// Recorded LibreOffice WASM 2.7.2 exports preserve Cambria, Arial, Courier New,
// and Times New Roman. Also cover aliases without exporting rendering substitutes.
for (const family of ["Cambria", "Arial", "Courier New", "Times New Roman", "Caladea", "Liberation Mono", "Helvetica", "Times-Roman", "Calibri"]) {
  it(`preserves the ${family} default for empty and image-only ODT paragraphs`, async () => {
    const input = source(family), original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, input, family);
    assert.deepEqual(input, original);
  });
}
for (const kind of ["theme", "style", "absent"] as const) it(`resolves the ${kind} default without changing explicit run fonts`, async () => {
  const input = source("Cambria", kind), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, kind === "absent" ? "Liberation Sans" : "Cambria");
});
for (const mode of ["file", "command", "input limit", "output limit", "storage", "cancel storage", "publish"] as const) it(`keeps default-family export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("Cambria", "theme"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<style:default-style')) {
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, "Cambria");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reached);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
