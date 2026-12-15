import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {it} from "node:test";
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
function document(runs: string, styles = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/></w:pPr>${runs}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function run(value: string, italic: boolean | undefined, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Noto Serif CJK SC" w:cs="DejaVu Sans"/>${italic === undefined ? "" : `<w:i w:val="${Number(italic)}"/>`}<w:iCs/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const property = (name: string | undefined, key: string): string | undefined => {
    const style = [...nodes, ...common].find(node => node.localName === "style" && attr(node, "name") === name);
    const properties = style?.children.find(node => node.localName === "text-properties");
    return properties && attr(properties, key) || (style && attr(style, "parent-style-name") ? property(attr(style, "parent-style-name"), key) : undefined);
  };
  return nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    const parent = nodes.find(node => node.children.includes(span));
    const posture = (key: string) => property(attr(span, "style-name"), key) ?? (parent ? property(attr(parent, "style-name"), key) : undefined);
    assert.equal(posture("font-style-asian"), posture("font-style"));
    assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
    return {text: text(span), posture: posture("font-style-asian"), complex: attr(properties, "font-style-complex")};
  });
}

// Recorded LibreOffice WASM 2.7.2 controls apply w:i to Western and Asian text.
for (const italic of [false, true]) for (const script of ["latin", "mixed"])
it(`preserves recorded ${italic ? "italic" : "normal"} ${script} posture`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-italic/odt-asian-format-i${Number(italic)}-${script}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const spans = inspect(files.get("/source.odt")!);
  assert.ok(spans.length > 0);
  for (const span of spans) assert.equal(span.posture, italic ? "italic" : "normal");
  assert.equal(spans.map(span => span.text).join(""), script === "mixed" ? "ABC 中文 123." : "ABC DEF 123.");
  assert.deepEqual(input, original);
});

it("preserves inherited posture, direct resets, defaults and independent complex posture", async () => {
  const styles = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:i/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const files = new Map([["/source.docx", document(
    run("Inherited 中文 ", undefined, '<w:rStyle w:val="Child"/>') +
    run("Reset 中文 ", false, '<w:rStyle w:val="Child"/>') +
    run("Default ABC", undefined), styles)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Inherited 中文 ", posture: "italic", complex: "italic"},
    {text: "Reset 中文 ", posture: "normal", complex: "italic"},
    {text: "Default ABC", posture: "normal", complex: "italic"}
  ]);
});
for (const styles of [
  '<w:docDefaults><w:rPrDefault><w:rPr><w:i/></w:rPr></w:rPrDefault></w:docDefaults>',
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:i/></w:rPr></w:style>'
]) it("preserves document and paragraph default italic", async () => {
  const files = new Map([["/source.docx", document(run("ABC 中文", undefined), styles)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: "ABC 中文", posture: "italic", complex: "italic"}]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps East Asian posture export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("ABC 中文 123.", true)), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-style-asian="italic"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [{text: "ABC 中文 123.", posture: "italic", complex: "italic"}]);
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
