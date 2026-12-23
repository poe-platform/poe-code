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
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(root), ...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style");
  const result: {text: string; kerning: string | undefined; font: string | undefined; size: string | undefined}[] = [];
  function visit(node: XmlElement, inherited?: string) {
    const selected = styles.find(style => attr(style, "name") === attr(node, "style-name"));
    let kerning: string | undefined;
    for (let style = selected; style; style = styles.find(parent => attr(parent, "name") === attr(style!, "parent-style-name"))) {
      const properties = style.children.find(child => child.localName === "text-properties");
      kerning ??= properties && attr(properties, "letter-kerning");
    }
    kerning ??= inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      const properties = selected!.children.find(child => child.localName === "text-properties")!;
      result.push({text: text(node), kerning, font: attr(properties, "font-family"), size: attr(properties, "font-size")});
    } else for (const child of node.children) visit(child, kerning);
  }
  visit(root);
  return result;
}
function document(body: string, styles = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function run(value: string, properties = "", font = "Arial"): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="${font}"/><w:sz w:val="40"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return inspect(files.get("/source.odt")!);
}

// Recorded LibreOffice WASM 2.7.2 controls: every nonzero w:kern enables
// automatic kerning, including 56 at 20pt (below Word's 28pt threshold).
for (const font of ["Arial", "Times New Roman", "Courier New"])
for (const threshold of [undefined, 0, 1, 56])
it(`retains automatic kerning for ${font}, w:kern=${threshold ?? "absent"}`, async () => {
  const value = "AVATAR To Wa AV.";
  const input = document(`<w:p>${run(value, threshold === undefined ? "" : `<w:kern w:val="${threshold}"/>`, font)}</w:p>`);
  assert.deepEqual(await convert(input), [{text: value, kerning: threshold === 0 ? "false" : "true", font, size: "20pt"}]);
});

it("preserves inherited kerning and explicit resets without coalescing different states", async () => {
  const styles = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:kern w:val="56"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' +
    '<w:style w:type="character" w:styleId="Reset"><w:basedOn w:val="Base"/><w:rPr><w:kern w:val="0"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:kern w:val="1"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ParagraphReset"><w:basedOn w:val="Paragraph"/><w:rPr><w:kern w:val="0"/></w:rPr></w:style>';
  const cases = [
    ["Before", "", "true"],
    [" café 🙂 AV ".repeat(2000), '<w:rStyle w:val="Child"/>', "true"],
    ["Direct reset", '<w:rStyle w:val="Child"/><w:kern w:val="0"/>', "false"],
    ["Enabled", '<w:kern w:val="1"/>', "true"],
    ["Style reset", '<w:rStyle w:val="Reset"/>', "false"],
    ["Override", '<w:rStyle w:val="Reset"/><w:kern w:val="56"/>', "true"],
    ["After", "", "true"]
  ] as const;
  const body = `<w:p>${cases.map(([value, properties]) => run(value, properties)).join("")}</w:p>` +
    `<w:tbl><w:tr><w:tc><w:p><w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>${run("Inherited paragraph")}${run("Cell reset", '<w:kern w:val="0"/>')}</w:p></w:tc></w:tr></w:tbl>` +
    `<w:p><w:pPr><w:pStyle w:val="ParagraphReset"/></w:pPr>${run("Paragraph reset")}</w:p>`;
  const expected = [...cases.map(([text, , kerning]) => ({text, kerning})),
    {text: "Inherited paragraph", kerning: "true"}, {text: "Cell reset", kerning: "false"}, {text: "Paragraph reset", kerning: "false"}];
  const actual = await convert(document(body, styles));
  assert.deepEqual(actual.map(({text, kerning}) => ({text, kerning})), expected);
  for (const span of actual) {assert.equal(span.font, "Arial"); assert.equal(span.size, "20pt");}
});

it("preserves document-default kerning and a direct false override", async () => {
  const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="56"/></w:rPr></w:rPrDefault></w:docDefaults>';
  const actual = await convert(document(`<w:p>${run("Inherited")}${run("Reset", '<w:kern w:val="0"/>')}${run("Inherited again")}</w:p>`, styles));
  assert.deepEqual(actual.map(({text, kerning}) => ({text, kerning})), [
    {text: "Inherited", kerning: "true"}, {text: "Reset", kerning: "false"}, {text: "Inherited again", kerning: "true"}
  ]);
});

it("disables implicit ODT kerning when empty run defaults are present", async () => {
  const actual = await convert(document(`<w:p>${run("Default")}${run("Enabled", '<w:kern w:val="1"/>')}${run("Reset")}</w:p>`, '<w:docDefaults><w:rPrDefault/></w:docDefaults>'));
  assert.deepEqual(actual.map(({text, kerning}) => ({text, kerning})), [
    {text: "Default", kerning: "false"}, {text: "Enabled", kerning: "true"}, {text: "Reset", kerning: "false"}
  ]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps kerning output bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const value = "AVATAR To Wa AV.";
  const input = document(`<w:p>${run(value, '<w:kern w:val="56"/>')}${run("Reset", '<w:kern w:val="0"/>')}</w:p>`);
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:letter-kerning="true"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [
        {text: value, kerning: "true", font: "Arial", size: "20pt"}, {text: "Reset", kerning: "false", font: "Arial", size: "20pt"}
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
