import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-punctuation-wrap/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array, expected: readonly string[]) {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  const styles = nodes.filter(node => node.localName === "style");
  const properties = paragraphs.map(paragraph => styles.find(style => attr(style, "name") === attr(paragraph, "style-name"))!.children.find(node => node.localName === "paragraph-properties")!);
  assert.deepEqual(properties.map(node => attr(node, "punctuation-wrap")), expected);
  return {nodes, entries, properties};
}

for (const entry of reference.cases) it(`preserves recorded DOCX punctuation wrapping: ${entry.name}`, async () => {
  const source = await readFile(new URL(`./fixtures/docx-punctuation-wrap/${entry.name}.docx`, import.meta.url));
  assert.equal(createHash("sha256").update(source).digest("hex"), entry.inputSHA256);
  const original = source.slice(), files = new Map([["/source.docx", new Uint8Array(source)]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, entries, properties} = inspect(files.get("/source.odt")!, entry.expected);
  const text = await runSofficeCli(["--convert-to", "txt", "/source.odt"], files);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.equal(decode(files.get("/source.txt")), "First paragraph.\nSecond paragraph.\n");
  assert.ok(nodes.some(node => attr(node, "font-size") === "11pt"));
  assert.ok(nodes.some(node => attr(node, "font-family") === "Calibri"));
  assert.deepEqual(properties.map(node => [attr(node, "margin-top"), attr(node, "margin-bottom")]), [["0pt", "0pt"], ["0pt", "0pt"]]);
  const layouts = [...elements(parseXml(decode(entries.get("styles.xml"))))].filter(node => node.localName === "page-layout-properties");
  assert.equal(attr(layouts[0]!, "page-width"), "612pt");
  assert.equal(attr(layouts[0]!, "page-height"), "792pt");
  assert.deepEqual(files.get("/source.docx"), new Uint8Array(original));
});

function input(defaults: string, parent: string, selected: string, direct: readonly string[], selectStyle = true) {
  const paragraphs = direct.map((properties, index) => `<w:p><w:pPr>${selectStyle ? '<w:pStyle w:val="Child"/>' : ""}${properties}</w:pPr><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Parent" w:default="1"><w:pPr>${parent}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/><w:pPr>${selected}</w:pPr></w:style></w:styles>`)
  });
}
const on = '<w:overflowPunct w:val="1"/>', off = '<w:overflowPunct w:val="0"/>';
for (const [name, defaults, parent, selected, direct, expected, selectStyle] of [
  ["document defaults", on, "", "", ["", off, ""], ["simple", "hanging", "simple"], true],
  ["default paragraph style", "", on, "", ["", off, ""], ["simple", "hanging", "simple"], false],
  ["parent style", "", on, "", ["", off, ""], ["simple", "hanging", "simple"], true],
  ["child false override", on, on, off, ["", on, ""], ["hanging", "simple", "hanging"], true],
  ["on/off lexical values", "", "", "", ['<w:overflowPunct/>', '<w:overflowPunct w:val="true"/>', '<w:overflowPunct w:val="on"/>', '<w:overflowPunct w:val="false"/>', '<w:overflowPunct w:val="off"/>', ""], ["simple", "simple", "simple", "hanging", "hanging", "hanging"], true]
] as const) it(`resolves punctuation wrapping through ${name}`, async () => {
  const files = new Map([["/source.docx", input(defaults, parent, selected, direct, selectStyle)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, expected);
});

for (const mode of ["command", "output limit", "storage limit", "cancel"] as const) it(`preserves punctuation wrapping and atomic output through ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), source = input("", "", "", [on, off]), previous = encode("previous");
  const controller = new AbortController(), failure = new Error(mode);
  const scratch = new Set<unknown>(), createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); return entry;};
  fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
  const write = PagedStorage.prototype.write; let written = 0;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      if (mode === "storage limit") throw failure;
    }
    return write.call(this, position, bytes);
  });
  let errors = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {errors += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", previous);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const pending = mode === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    }) : runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, stdout, stderr
    });
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0);
      inspect(await readFuseFile(fs, "/source.odt"), ["simple", "hanging"]);
    } else if (mode === "storage limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(errors.includes("XML storage operation failed"), errors);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), previous);
    }
    if (mode !== "storage limit") assert.equal(errors, "");
    assert.ok(written > 2048);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
