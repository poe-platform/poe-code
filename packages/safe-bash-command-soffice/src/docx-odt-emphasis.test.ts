import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-emphasis/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), header = new DataView(output.buffer, output.byteOffset);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  function emphasis(name: string | undefined): string | undefined {
    const style = [...content, ...styles].find(node => node.localName === "style" && attr(node, "name") === name);
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, "text-emphasize")) ?? emphasis(attr(style, "parent-style-name"));
  }
  return content.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    const named = content.find(node => node.localName === "span" && node !== span && [...elements(node)].includes(span));
    return {text: text(span), emphasis: emphasis(attr(span, "style-name")) ?? (named && emphasis(attr(named, "style-name"))), properties};
  });
}

// Recorded LibreOffice WASM 2.7.2 text properties, including explicit none.
for (const [kind, emphasis] of [["none", "none"], ["dot", "dot above"], ["circle", "circle above"], ["comma", "accent above"], ["underDot", "dot below"]] as const)
for (const size of [12, 20]) it(`preserves ${kind} emphasis at ${size}pt in ODT`, async () => {
  const input = fixture(`${kind}-${size}`), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(({text, emphasis}) => ({text, emphasis})), [
    {text: "Before ", emphasis: undefined}, {text: "AB CD", emphasis}, {text: " After", emphasis: undefined}
  ]);
  assert.deepEqual(runs.map(run => attr(run.properties, "font-size")), ["12pt", `${size}pt`, "12pt"]);
  for (const run of runs) assert.equal(attr(run.properties, "font-family"), "Arial");
});

it("keeps inherited emphasis, explicit resets and surrounding Unicode in streamed table cells", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined],
    [" café  🙂 ".repeat(2000), '<w:rStyle w:val="Child"/>', "circle above"],
    ["Reset", '<w:rStyle w:val="Child"/><w:em w:val="none"/>', "none"],
    ["Below", '<w:rStyle w:val="Child"/><w:em w:val="underDot"/>', "dot below"],
    [" After", "", undefined]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/><w:i/><w:color w:val="123456"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Emphasized"><w:rPr><w:em w:val="circle"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Emphasized"/></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.text), cases.map(([text]) => text));
  assert.deepEqual(runs.map(run => run.emphasis), cases.map(([, , emphasis]) => emphasis));
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"]]) assert.equal(attr(properties, name!), value);
  }
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps emphasis export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("underDot-20"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-emphasize="dot below"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")).map(({text, emphasis}) => ({text, emphasis})), [
        {text: "Before ", emphasis: undefined}, {text: "AB CD", emphasis: "dot below"}, {text: " After", emphasis: undefined}
      ]);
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

it("keeps explicit none out of PDF superscript and subscript metrics in table cells", async () => {
  const displays = [];
  for (const emphasis of ["", '<w:em w:val="none"/>']) {
    const input = createStoredZipArchive({"word/document.xml": encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl>${["superscript", "subscript"].map(align => `<w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:vertAlign w:val="${align}"/>${emphasis}</w:rPr><w:t>AB CD</w:t></w:r></w:p></w:tc></w:tr>`).join("")}</w:tbl></w:body></w:document>`
    )});
    const files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(files.get("/source.pdf")!).getPage(0).evaluateDisplayList();
    displays.push({glyphs: display.glyphs.map(({unicode, fontSize, baselineY, matrix}) => ({unicode, fontSize, baselineY, matrix})), paths: display.paths});
  }
  assert.deepEqual(displays[1], displays[0]);
});
