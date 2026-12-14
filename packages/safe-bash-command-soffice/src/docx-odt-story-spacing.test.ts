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

function source(kind: "header" | "footer" | "none", size = 11, family = "Arial", multiline = false, variant = "default") {
  const paragraph = `<w:p><w:pPr><w:spacing w:after="240" w:line="276" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>Story</w:t>${multiline ? "<w:br/><w:t>Second line</w:t>" : ""}</w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr>${kind === "none" ? "" : `<w:${kind}Reference w:type="${variant}" r:id="story"/>`}${variant === "first" ? "<w:titlePg/>" : ""}<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${paragraph}</w:${kind === "header" ? "hdr" : "ftr"}>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="${w}"><w:evenAndOddHeaders/></w:settings>`)
  });
}

function inspect(output: Uint8Array, story: boolean) {
  const parts = readZipArchiveEntries(output), xml = decode(parts.get("settings.xml"));
  const settings = [...elements(parseXml(xml))];
  const values = Object.fromEntries(settings.filter(node => node.localName === "config-item").map(node => [attr(node, "name"), node.text]));
  assert.equal(values.HeaderSpacingBelowLastPara, story ? "true" : undefined);
  assert.equal(values.AddExternalLeading, "true");
  assert.equal(values.UseFormerLineSpacing, "false");
  assert.ok(xml.includes('xmlns:ooo="http://openoffice.org/2004/office"'));
  assert.equal(settings.filter(node => attr(node, "name") === "HeaderSpacingBelowLastPara").length, story ? 1 : 0);
  if (story) assert.equal(attr(settings.find(node => attr(node, "name") === "HeaderSpacingBelowLastPara")!, "type"), "boolean");
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.equal(manifest.filter(node => attr(node, "full-path") === "settings.xml" && attr(node, "media-type") === "text/xml").length, 1);
  const body = [...elements(parseXml(decode(parts.get("content.xml"))))];
  assert.ok(body.some(node => node.text === "Body"));
  return [...elements(parseXml(decode(parts.get("styles.xml"))))];
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM flag-only comparisons:
// 11/18/24pt footers move up 1.85/3.10/4.10pt; header controls stay exact.
// The same flag retains the last paragraph's after-spacing in both stories.
for (const kind of ["header", "footer", "none"] as const) for (const [size, family, multiline] of [
  [8.5, "Arial", false], [11, "Arial", false], [18, "Courier New", false],
  [24, "Times New Roman", false], [11, "Calibri", true]
] as const) it(`retains last ${kind} paragraph spacing at ${size}pt ${family}, multiline ${multiline}`, async () => {
  const input = source(kind, size, family, multiline), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const styles = inspect(files.get("/source.odt")!, kind !== "none");
  if (kind !== "none") {
    const story = styles.find(node => node.localName === kind)!;
    const paragraphs = story.children.filter(node => node.localName === "p");
    assert.equal(paragraphs.length, 1);
    const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraphs[0]!, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "margin-bottom"), "12pt");
    assert.equal(attr(properties, "line-height"), "115%");
    assert.equal([...elements(story)].filter(node => node.localName === "line-break").length, multiline ? 1 : 0);
  }
  assert.deepEqual(input, original);
});

for (const kind of ["header", "footer"] as const) for (const variant of ["first", "even"]) it(`retains last paragraph spacing with only a ${variant} ${kind}`, async () => {
  const files = new Map([["/source.docx", source(kind, 11, "Arial", false, variant)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, true);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps story spacing export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", 18, "Courier New", true), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('config:name="HeaderSpacingBelowLastPara"')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), true);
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
