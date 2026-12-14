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
function run(value: string, size: number | undefined, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Noto Serif CJK SC" w:cs="DejaVu Sans"/>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}<w:szCs w:val="28"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size-asian"), attr(properties, "font-size"));
    assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
    return {text: text(span), size: attr(properties, "font-size-asian"), complex: attr(properties, "font-size-complex")};
  });
}


// Recorded LibreOffice WASM controls use w:sz for Western and Asian text.
for (const size of [8, 12, 20]) for (const script of ["latin", "mixed"])
it(`preserves the recorded ${size}pt ${script} size`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-size/odt-asian-format-sz${size * 2}-${script}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const spans = inspect(files.get("/source.odt")!);
  assert.ok(spans.length > 0);
  for (const span of spans) assert.equal(span.size, `${size}pt`);
  assert.deepEqual(input, original);
});

it("preserves inherited sizes, direct resets and independent complex sizes", async () => {
  const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:rPr><w:sz w:val="40"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const files = new Map([["/source.docx", document(
    run("Inherited 中文 ", undefined, '<w:rStyle w:val="Child"/>') +
    run("Reset 中文 ", 12, '<w:rStyle w:val="Child"/>') +
    run("Default ABC", undefined), styles)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Inherited 中文 ", size: undefined, complex: "14pt"},
    {text: "Reset 中文 ", size: "12pt", complex: "14pt"},
    {text: "Default ABC", size: "12pt", complex: "14pt"}
  ]);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const common = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const base = common.find(node => attr(node, "display-name") === "Base")!;
  const child = common.find(node => attr(node, "display-name") === "Child")!;
  assert.equal(attr(base.children[0]!, "font-size"), "20pt");
  assert.equal(attr(base.children[0]!, "font-size-asian"), "20pt");
  assert.equal(attr(child, "parent-style-name"), attr(base, "name"));
  const bindings = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))]
    .filter(node => node.localName === "span" && attr(node, "style-name") === attr(child, "name"));
  assert.deepEqual(bindings.map(text), ["Inherited 中文 ", "Reset 中文 "]);
});
for (const [styles, size, expected] of [
  ["", undefined, undefined],
  ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="36"/></w:rPr></w:style>', undefined, "18pt"],
  ["", 9.5, "9.5pt"]
] as const) it(`keeps absent, paragraph and fractional sizes (${expected ?? "absent"})`, async () => {
  const files = new Map([["/source.docx", document(run("ABC 中文", size), styles)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: "ABC 中文", size: expected, complex: "14pt"}]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps East Asian size export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("ABC 中文 123.", 20)), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-size-asian="20pt"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [{text: "ABC 中文 123.", size: "20pt", complex: "14pt"}]);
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
