import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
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
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))].filter(node => node.localName === "style");
  const body = nodes.find(node => node.localName === "body")!;
  const hidden = nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).filter(span => {
    let display: string | undefined;
    for (let owner: XmlElement | undefined = span; owner && display === undefined; owner = nodes.find(node => node.children.includes(owner!))) {
      for (let style = styles.find(style => attr(style, "name") === attr(owner!, "style-name")); style && display === undefined;
        style = styles.find(parent => attr(parent, "name") === attr(style!, "parent-style-name"))) {
        const properties = style.children.find(node => node.localName === "text-properties");
        display = properties && attr(properties, "display");
      }
    }
    return display === "none";
  });
  return {text: text(body), hidden: hidden.map(text).join("")};
}
function document(properties: string, styles = "", paragraph = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:rPr>${properties}</w:rPr><w:t>HiddenProbe</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]), original = input.slice();
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return files.get("/source.odt")!;
}

// Recorded LibreOffice WASM 2.7.2 controls preserve all authored text and use
// text:display="none" for the five active hidden cases.
for (const name of ["plain", "direct", "paragraph", "character", "paragraph-parent", "character-parent", "paragraph-reset", "character-reset"])
it(`retains editable hidden content and reversible visibility (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hidden-content/odt-hidden-${name}.docx`, import.meta.url)));
  const output = await convert(input), hidden = name !== "plain" && !name.endsWith("reset");
  const actual = inspect(output);
  assert.equal(actual.text, "Before HiddenProbe After");
  assert.equal(actual.hidden.includes("HiddenProbe"), hidden);
  for (const reveal of [false, true]) {
    const parts = Object.fromEntries(readZipArchiveEntries(output));
    if (reveal) for (const path of ["content.xml", "styles.xml"])
      parts[path] = encode(decode(parts[path]).replaceAll(' text:display="none"', ""));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/converted.odt", createStoredZipArchive(parts));
      let diagnostic = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/converted.odt"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const visible = PdfDocument.load(await readFuseFile(fs, "/converted.pdf")).extractText();
      assert.equal(visible.includes("HiddenProbe"), reveal || !hidden, visible);
    } finally {await fs.destroy();}
  }
});

it("resolves defaults, nearest style settings and all direct on/off values without dropping text", async () => {
  const base = '<w:style w:type="character" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style>';
  for (const [properties, styles, paragraph, hidden] of [
    ...["", "1", "true", "on"].map(value => [`<w:vanish${value ? ` w:val="${value}"` : ""}/>`, "", "", true] as const),
    ...["0", "false", "off"].map(value => [`<w:rStyle w:val="Base"/><w:vanish w:val="${value}"/>`, base, "", false] as const),
    ["", '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>', "", true],
    ["", '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:vanish/></w:rPr></w:style>', "", true],
    ['<w:rStyle w:val="Child"/>', base + '<w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:vanish/></w:rPr></w:style>', "", true],
    ['<w:rStyle w:val="Child"/>', base + '<w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style>', "", false],
    ['<w:webHidden/><w:specVanish/>', "", "", false]
  ] as const) {
    assert.deepEqual(inspect(await convert(document(properties, styles, paragraph))), {text: "HiddenProbe", hidden: hidden ? "HiddenProbe" : ""});
  }
});

it("retains paragraph hidden overrides of document defaults in ODT", async () => {
  for (const hidden of [0, 1]) {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>'
      + `<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:vanish w:val="${hidden}"/></w:rPr></w:style>`;
    assert.deepEqual(inspect(await convert(document("", styles, '<w:pStyle w:val="Paragraph"/>'))),
      {text: "HiddenProbe", hidden: hidden ? "HiddenProbe" : ""});
  }
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps hidden content bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("<w:vanish/>"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('text:display="none"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), {text: "HiddenProbe", hidden: "HiddenProbe"});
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
