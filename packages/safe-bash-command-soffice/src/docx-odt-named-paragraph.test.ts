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
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function source(mode: string, name = "Effect", direct = "") {
  const run = (value: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="36"/></w:rPr><w:t>${value}</w:t></w:r>`;
  const paragraphs = ["First paragraph", "Second paragraph"].map((value, index) => `<w:p><w:pPr>${mode === "all" || index === 0 && mode !== "none" ? `<w:pStyle w:val="${mode === "child" ? "Child" : mode === "missing" ? "Missing" : "Effect"}"/>` : ""}<w:spacing w:before="120" w:after="240" w:line="240"/><w:ind w:left="360" w:right="180" w:firstLine="120"/><w:jc w:val="left"/>${direct}</w:pPr>${run(value)}</w:p>`).join("");
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Effect"><w:name w:val="${name}"/></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraphs}<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="header" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>'),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p>${run("Header control")}</w:p></w:hdr>`)
  });
}
async function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return files.get("/source.odt")!;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const common = styles.find(node => node.localName === "styles")!.children.filter(node => node.localName === "style" && attr(node, "family") === "paragraph");
  const paragraphs = nodes.find(node => node.localName === "text")!.children;
  const automatic = paragraphs.map(node => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!);
  const header = styles.find(node => node.localName === "header")!;
  return {common, nodes, paragraphs, automatic, header, styles};
}
function effective(style: XmlElement | undefined, common: XmlElement[], property: string): string | undefined {
  if (!style) return undefined;
  const own = style.children.find(node => node.localName === "paragraph-properties");
  return (own && attr(own, property)) ?? effective(common.find(node => attr(node, "name") === attr(style, "parent-style-name")), common, property);
}

// Recorded LibreOffice WASM 2.7.2 controls: editing only Effect's background
// reaches the selected paragraphs (including Child), with the header unchanged.
// This tests linkage; BackgroundParaOverDrawings paint parity is separate.
for (const mode of ["none", "first", "all", "child"]) it(`retains editable body paragraph names and parents (${mode})`, async () => {
  const {common, nodes, paragraphs, automatic, header, styles} = inspect(await convert(source(mode)));
  assert.deepEqual(paragraphs.map(text), ["First paragraph", "Second paragraph"]);
  assert.equal(text(header), "Header control");
  assert.deepEqual(common.filter(node => attr(node, "display-name")).map(node => attr(node, "display-name")).sort(), mode === "none" ? [] : mode === "child" ? ["Child", "Effect"] : ["Effect"]);
  const effect = common.find(node => attr(node, "display-name") === "Effect");
  const child = common.find(node => attr(node, "display-name") === "Child");
  if (mode !== "none") assert.ok(effect, "the authored name must survive export");
  if (mode === "child") {assert.ok(child); assert.equal(attr(child, "parent-style-name"), attr(effect!, "name"));}
  for (const named of common) assert.equal(named.children.length, 0, "identity must not introduce formatting");
  for (const style of automatic) {
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    for (const [name, value] of [["text-align", "left"], ["margin-left", "18pt"], ["margin-right", "9pt"], ["text-indent", "6pt"], ["margin-top", "6pt"], ["margin-bottom", "12pt"], ["contextual-spacing", "false"]]) assert.equal(attr(properties, name!), value);
    assert.equal(effective(style, common, "background-color"), undefined);
  }
  const before = JSON.stringify({automatic, paragraphs, header});
  // Apply the same common-style-only edit to the parsed exported document.
  const edited = parseXml('<style:paragraph-properties xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" fo:background-color="#ffff00"/>');
  if (effect) common[common.indexOf(effect)] = {...effect, children: [edited]};
  else common.push(parseXml('<style:style xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" style:name="Effect" style:family="paragraph"/>'));
  assert.deepEqual(automatic.map(style => effective(style, common, "background-color")), mode === "none" ? [undefined, undefined] : mode === "all" ? ["#ffff00", "#ffff00"] : ["#ffff00", undefined]);
  const headerStyle = styles.find(node => node.localName === "style" && attr(node, "name") === attr(header.children[0]!, "style-name"));
  assert.equal(effective(headerStyle, common, "background-color"), undefined);
  assert.equal(JSON.stringify({automatic, paragraphs, header}), before);
  const runs = nodes.filter(node => node.localName === "text-properties" && attr(node, "font-family"));
  assert.ok(runs.length);
  for (const run of runs) {assert.equal(attr(run, "font-family"), "Arial"); assert.equal(attr(run, "font-size"), "18pt");}
});

it("streams long Unicode names and keeps IDs distinct from display names", async () => {
  const result = inspect(await convert(source("child", "名😀&amp;".repeat(4096))));
  assert.ok(result.common.some(node => attr(node, "display-name") === "名😀&".repeat(4096)));
  const child = result.common.find(node => attr(node, "display-name") === "Child")!;
  assert.equal(attr(result.automatic[0]!, "parent-style-name"), attr(child, "name"));
  const sameNames = inspect(await convert(source("child", "Child")));
  const named = sameNames.common.filter(node => attr(node, "display-name") === "Child");
  assert.equal(named.length, 2);
  assert.notEqual(attr(named[0]!, "name"), attr(named[1]!, "name"));
  assert.equal(attr(named[0]!, "parent-style-name"), attr(named[1]!, "name"));
});

it("ignores missing selections and retains contextual spacing and direct fill", async () => {
  assert.equal(inspect(await convert(source("missing"))).common.filter(node => attr(node, "display-name")).length, 0);
  const {automatic, common} = inspect(await convert(source("child", "Effect", '<w:contextualSpacing/><w:shd w:val="clear" w:fill="00FF00"/>')));
  assert.ok(common.some(node => attr(node, "display-name") === "Effect"));
  assert.equal(effective(automatic[0], common, "contextual-spacing"), "true");
  assert.equal(effective(automatic[0], common, "background-color"), "#00ff00");
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps named paragraph export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:display-name=')) {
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
      const output = await readFuseFile(backing, "/source.odt");
      assert.deepEqual(output, await convert(input), "command and file routes must agree byte-for-byte");
      assert.ok(inspect(output).common.some(node => attr(node, "display-name") === "Effect"));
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
