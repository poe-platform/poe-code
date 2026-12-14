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
const context = (value: string | undefined) => value === undefined ? "" : `<w:contextualSpacing${value === "" ? "" : ` w:val="${value}"`}/>`;

function source(kind: "header" | "footer", names: string[], direct: (string | undefined)[], enabled: string | undefined, extra = "", defaults = "") {
  const paragraphs = names.map((name, index) => `<w:p><w:pPr>${name ? `<w:pStyle w:val="${name}"/>` : ""}${context(direct[index])}</w:pPr><w:r><w:t>${["Alpha", "Beta", "Gamma"][index]}</w:t></w:r></w:p>`).join("");
  const styles = ["A", "B"].map(name => `<w:style w:type="paragraph" w:styleId="${name}"${name === "A" ? ' w:default="1"' : ""}><w:pPr><w:spacing w:before="120" w:after="240" w:line="240"/>${context(enabled)}</w:pPr></w:style>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body marker</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${paragraphs}</w:${kind === "header" ? "hdr" : "ftr"}>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults>${styles}<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="A"/></w:style><w:style w:type="paragraph" w:styleId="Sibling"><w:basedOn w:val="A"/></w:style>${extra}</w:styles>`)
  });
}

function inspect(output: Uint8Array, kind: "header" | "footer", names: string[], flags: boolean[]) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const named = [...elements(parseXml(decode(parts.get("styles.xml"))))].find(node => node.localName === "styles")!.children;
  const paragraphs = content.find(node => node.localName === kind)!.children;
  assert.equal(paragraphs.length, names.length);
  const parents: string[] = [];
  for (const [index, paragraph] of paragraphs.entries()) {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    assert.equal(attr(properties, "contextual-spacing"), String(flags[index]));
    assert.equal(attr(properties, "margin-top"), "6pt");
    assert.equal(attr(properties, "margin-bottom"), "12pt");
    const parent = attr(style, "parent-style-name");
    assert.ok(parent, "contextual spacing requires a named paragraph-style identity");
    parents.push(parent);
    const definitions = named.filter(node => node.localName === "style" && attr(node, "family") === "paragraph" && attr(node, "name") === parent);
    assert.equal(definitions.length, 1);
    assert.ok(definitions[0]!.children.every(node => node.localName === "text-properties"), "identity does not copy paragraph formatting");
  }
  for (let a = 0; a < names.length; a++) for (let b = 0; b < names.length; b++) {
    assert.equal(parents[a] === parents[b], names[a] === names[b], "preserve identities even when formatting is identical");
  }
  const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.deepEqual(paragraphs.map(text), ["Alpha", "Beta", "Gamma"]);
  const body = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  assert.deepEqual(body.filter(node => node.localName === "p").map(text), ["Body marker"]);
  return {paragraphs, content, named};
}

// Sixteen recorded LibreOffice WASM controls require both the effective flag and
// parent identity. Keep authored margins: Writer decides each side of a gap
// from the current neighbors, including the asymmetric middle-off case.
for (const kind of ["header", "footer"] as const) for (const [name, names, direct, enabled, flags] of [
  ["same on", ["A", "A", "A"], [], "1", [true, true, true]],
  ["same off", ["A", "A", "A"], [], "0", [false, false, false]],
  ["different on", ["A", "B", "A"], [], "1", [true, true, true]],
  ["mixed", ["A", "A", "B"], [], "1", [true, true, true]],
  ["direct on", ["A", "A", "A"], ["1", "1", "1"], "0", [true, true, true]],
  ["direct off", ["A", "A", "A"], ["0", "0", "0"], "1", [false, false, false]],
  ["middle off", ["A", "A", "A"], [undefined, "0"], "1", [true, false, true]],
  ["inherited", ["Child", "Child", "Child"], [], "1", [true, true, true]],
  ["siblings", ["Child", "Sibling", "A"], [], "1", [true, true, true]],
  ["default style", ["", "A", "Missing"], [], "1", [true, true, true]],
  ["enabled spellings", ["A", "A", "A"], ["", "on", "true"], "0", [true, true, true]],
  ["disabled spellings", ["A", "A", "A"], ["0", "off", "false"], "1", [false, false, false]]
] as const) it(`preserves ${kind} contextual spacing: ${name}`, async () => {
  const input = source(kind, [...names], [...direct], enabled), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, kind, name === "default style" ? ["A", "A", "A"] : [...names], [...flags]);
  assert.deepEqual(input, original);
});

it("keeps a named style reset ahead of its parent and document defaults", async () => {
  const extra = '<w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Child"/><w:pPr><w:contextualSpacing w:val="0"/></w:pPr></w:style>';
  const files = new Map([["/source.docx", source("header", ["Reset", "Reset", "Child"], [undefined, "1"], "1", extra, context("1"))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, "header", ["Reset", "Reset", "Child"], [false, true, true]);
});

it("inherits document contextual spacing when paragraph styles do not set it", async () => {
  const files = new Map([["/source.docx", source("footer", ["Child", "A", "B"], [], undefined, "", context("1"))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, "footer", ["Child", "A", "B"], [true, true, true]);
});

for (const kind of ["header", "footer"] as const) it(`keeps ${kind} style identity through paragraph edits and reordering`, async () => {
  const extra = '<w:style w:type="paragraph" w:styleId="Sized"><w:basedOn w:val="A"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Other"><w:basedOn w:val="Sized"/></w:style>';
  const files = new Map([["/source.docx", source(kind, ["Sized", "Other", "Sized"], [undefined, undefined, "0"], "1", extra)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {paragraphs, content, named} = inspect(files.get("/source.odt")!, kind, ["Sized", "Other", "Sized"], [true, true, false]);
  const style = (paragraph: XmlElement) => content.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
  const identities = paragraphs.map(paragraph => attr(style(paragraph), "parent-style-name"));
  for (const paragraph of paragraphs) {
    const parent = named.find(node => attr(node, "name") === attr(style(paragraph), "parent-style-name"))!;
    assert.equal(attr(parent.children[0]!, "font-size"), "12pt");
    assert.equal(attr(style(paragraph).children.find(node => node.localName === "text-properties") ?? style(paragraph), "font-size"), undefined);
  }
  // Moving the third paragraph next to the first keeps their common identity,
  // while its direct reset and authored margins remain independently editable.
  const reordered = [paragraphs[0]!, paragraphs[2]!, paragraphs[1]!];
  assert.deepEqual(reordered.map(paragraph => attr(style(paragraph), "parent-style-name")), [identities[0], identities[0], identities[1]]);
  const properties = reordered.map(paragraph => style(paragraph).children.find(node => node.localName === "paragraph-properties")!);
  assert.deepEqual(properties.map(node => attr(node, "contextual-spacing")), ["true", "false", "true"]);
  properties[1] = {...properties[1]!, attributes: properties[1]!.attributes.map(attribute => attribute.localName === "contextual-spacing" ? {...attribute, value: "true"} : attribute)};
  assert.deepEqual(properties.map(node => attr(node, "contextual-spacing")), ["true", "true", "true"]);
  assert.deepEqual(properties.map(node => [attr(node, "margin-top"), attr(node, "margin-bottom")]), Array(3).fill(["6pt", "12pt"]));
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps contextual spacing export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer", ["Child", "Child", "B"], [undefined, "0"], "1"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:contextual-spacing="') && decode(bytes).includes('fo:margin-top="6pt"')) {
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
      inspect(await readFuseFile(backing, "/source.odt"), "footer", ["Child", "Child", "B"], [true, false, true]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
