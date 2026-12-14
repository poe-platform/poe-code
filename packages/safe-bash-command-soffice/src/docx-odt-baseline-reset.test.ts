import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = (node: XmlElement): string => node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function source(properties = '<w:vertAlign w:val="baseline"/>', inherited = "") {
  const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/>${properties}</w:rPr><w:t>${value}</w:t></w:r>`;
  const paragraph = `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("Before")}${run("X", properties)}${run("After")}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraph}<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Parent"><w:rPr>${inherited ? `<w:vertAlign w:val="${inherited}"/>` : ""}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}</w:ftr>`)
  });
}
function inspect(output: Uint8Array, expected: (string | undefined)[]) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const paragraphs = [...content, ...styles].filter(node => node.localName === "p" && text(node) === "BeforeXAfter");
  assert.equal(paragraphs.length, 4, "body, cell, header and footer");
  for (const paragraph of paragraphs) {
    const spans = paragraph.children.filter(node => node.localName === "span");
    assert.deepEqual(spans.map(text), expected.length === 1 ? ["BeforeXAfter"] : ["Before", "X", "After"], JSON.stringify(paragraph));
    const properties = spans.map(span => [...content, ...styles].find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!.children.find(node => node.localName === "text-properties")!);
    assert.deepEqual(properties.map(node => attr(node, "text-position")), expected);
    assert.deepEqual(properties.map(node => attr(node, "font-size")), expected.map(() => "24pt"));
    assert.deepEqual(properties.map(node => attr(node, "font-family")), expected.map(() => "Arial"));
  }
}

// Recorded LibreOffice WASM 2.7.2: explicit baseline exports 0% 100%;
// absent alignment and numeric position=0 coalesce without a reset.
for (const inherited of ["", "superscript", "subscript"]) for (const reset of ["baseline", "plain", "zero"]) {
  if (reset === "zero" && inherited) continue;
  it(`retains ${reset} with ${inherited || "plain"} inheritance in all four text locations`, async () => {
    const input = source(reset === "baseline" ? '<w:vertAlign w:val="baseline"/>' : reset === "zero" ? '<w:position w:val="0"/>' : "", inherited);
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const position = inherited === "superscript" ? "super 58%" : inherited === "subscript" ? "sub 58%" : undefined;
    inspect(files.get("/source.odt")!, reset === "baseline" ? [position, "0% 100%", position] : [position]);
    assert.deepEqual(input, original);
  });
}

for (const [properties, expected] of [
  ['<w:position w:val="6"/>', [undefined, "12.5% 100%", undefined]],
  ['<w:vertAlign w:val="baseline"/><w:position w:val="-6"/>', [undefined, "-12.5% 100%", undefined]],
  ['<w:vertAlign w:val="baseline"/><w:position w:val="0"/>', [undefined, "0% 100%", undefined]]
] as const) it(`preserves numeric position precedence with ${properties}`, async () => {
  const input = source(properties), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, [...expected]);
});

for (const mode of ["file", "command", "storage", "cancel", "output limit"] as const) it(`keeps baseline conversion bounded and atomic (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), input = source(), saved = encode("previous ODT"), controller = new AbortController(), failure = new Error(mode);
  const scratch = new Set<unknown>();
  let reached = false, opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text-position="0% 100%"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(fs, "/source.odt"), [undefined, "0% 100%", undefined]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
