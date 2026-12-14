import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function source(kind: "body" | "header" | "footer", mode: string, before = 6) {
  const paragraphs = ["Alpha", "Beta", "Gamma"].map(text => `<w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="240"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("");
  const parts: Record<string, Uint8Array> = {
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${kind === "body" ? paragraphs : '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'}<w:sectPr>${kind === "body" ? "" : `<w:${kind}Reference w:type="default" r:id="story"/>`}</w:sectPr></w:body></w:document>`)
  };
  if (kind !== "body") {
    parts["word/_rels/document.xml.rels"] = encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`);
    const tag = kind === "header" ? "hdr" : "ftr";
    parts["word/story.xml"] = encode(`<w:${tag} xmlns:w="${w}">${paragraphs}</w:${tag}>`);
  }
  if (mode !== "no-settings") parts["word/settings.xml"] = encode(`<w:settings xmlns:w="${w}"><w:compat>${mode === "absent" ? "" : `<w:doNotUseHTMLParagraphAutoSpacing${mode === "empty" ? "" : ` w:val="${mode}"`}/>`}</w:compat></w:settings>`);
  return createStoredZipArchive(parts);
}

function inspect(output: Uint8Array, expected: boolean, kind: "body" | "header" | "footer", before = 6) {
  const parts = readZipArchiveEntries(output), settingsXml = decode(parts.get("settings.xml"));
  const settings = [...elements(parseXml(settingsXml))];
  assert.ok(settingsXml.includes('xmlns:ooo="http://openoffice.org/2004/office"'));
  for (const [name, value] of [["AddParaTableSpacing", expected], ["AddParaTableSpacingAtStart", true], ["AddExternalLeading", true], ["UseFormerLineSpacing", false]] as const) {
    const items = settings.filter(node => node.localName === "config-item" && attr(node, "name") === name);
    assert.equal(items.length, 1, name);
    assert.equal(attr(items[0]!, "type"), "boolean");
    assert.equal(items[0]!.text, String(value), name);
  }
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.equal(manifest.filter(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml").length, 1);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const parent = kind === "body" ? content.find(node => node.localName === "text")! : styles.find(node => node.localName === kind)!;
  const paragraphs = parent.children.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, 3);
  for (const paragraph of paragraphs) {
    const style = [...content, ...styles].find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "margin-top"), `${before}pt`);
    assert.equal(attr(properties, "margin-bottom"), "12pt");
  }
  const text = (node: XmlElement): string => node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.deepEqual(paragraphs.map(text), ["Alpha", "Beta", "Gamma"]);
}

// Recorded LibreOffice WASM 2.7.2 flag-only controls match glyphs and pixels
// for all nine body/header/footer × absent/false/true cases. False uses the
// larger adjacent margin; true adds them. Paragraph XML keeps authored margins.
for (const kind of ["body", "header", "footer"] as const) for (const mode of ["absent", "0", "1"])
it(`retains Word adjacent-paragraph margin mode ${mode} in ${kind}`, async () => {
  const input = source(kind, mode), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, mode === "1", kind);
  assert.deepEqual(input, original);
});

for (const mode of ["no-settings", "empty", "false", "off", "true", "on"])
it(`reads Word margin mode ${mode}`, async () => {
  const files = new Map([["/source.docx", source("body", mode)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, ["empty", "true", "on"].includes(mode), "body");
});

for (const kind of ["header", "footer"] as const) for (const before of [6, 12, 18])
it(`preserves authored ${kind} margins ${before}/12`, async () => {
  const files = new Map([["/source.docx", source(kind, "absent", before)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, false, kind, before);
});

for (const [extension, input] of [
  ["rtf", encode("{\\rtf1\\ansi\\sb120\\sa240 Alpha\\par Beta\\par Gamma}")],
  ["odt", createStoredZipArchive({"content.xml": encode('<office:document-content><office:body><office:text><text:p>Alpha</text:p></office:text></office:body></office:document-content>')})]
] as const) it(`keeps ${extension} source defaults separate from Word compatibility`, async () => {
  const files = new Map([[`/source.${extension}`, input]]);
  const result = await runSofficeCli(["--convert-to", "docx", `/source.${extension}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.docx")!);
  assert.equal(decode(parts.get("word/settings.xml")).includes("doNotUseHTMLParagraphAutoSpacing"), false);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps margin mode export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", "1"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('config:name="AddParaTableSpacing"')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), true, "footer");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
