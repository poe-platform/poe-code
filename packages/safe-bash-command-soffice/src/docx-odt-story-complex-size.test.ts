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
function document(runs: string, styles = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body אבג", 11)}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p>${runs}</w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${runs}</w:p></w:ftr>`)
  });
}
function run(value: string, complex?: number, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/>${complex === undefined ? "" : `<w:szCs w:val="${complex * 2}"/>`}${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const runs = (nodes: XmlElement[]) => nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = [...styles, ...content].find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "font-weight"), "normal");
    assert.equal(attr(properties, "font-style"), "normal");
    assert.equal(attr(properties, "text-position"), undefined);
    return {text: text(span), complex: attr(properties, "font-size-complex")};
  });
  assert.deepEqual(runs(content), [{text: "Body אבג", complex: "11pt"}]);
  return ["header", "footer"].map(kind => {
    const story = [...elements(styles.find(node => node.localName === kind)!)];
    for (const paragraph of story.filter(node => node.localName === "p")) {
      const style = styles.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
      assert.equal(attr(style.children.find(node => node.localName === "paragraph-properties")!, "line-height"), "normal");
    }
    return runs(story);
  });
}

// Recorded LibreOffice WASM 2.7.2 controls retain 8/12/20pt complex sizes
// independently of Arial 12pt in headers/footers, including Latin-only text.
for (const size of [8, 12, 20]) for (const value of ["ABC 123.", "ABC אבג 123."])
it(`preserves independent story complex size ${size}pt in ${value}`, async () => {
  const input = document(run(value, size)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [{text: value, complex: `${size}pt`}]);
  assert.deepEqual(input, original);
});

it("keeps inherited, overridden, fractional and absent complex sizes separate in adjacent story runs", async () => {
  const input = document(
    run("Inherited אבג ", undefined, '<w:rStyle w:val="Child"/>') +
    run("Override אבג ", 8, '<w:rStyle w:val="Child"/>') +
    run("Fraction אבג ", 10.5) + run("Absent אבג"),
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
  );
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const story of inspect(files.get("/source.odt")!)) assert.deepEqual(story, [
    {text: "Inherited אבג ", complex: "20pt"}, {text: "Override אבג ", complex: "8pt"},
    {text: "Fraction אבג ", complex: "10.5pt"}, {text: "Absent אבג", complex: undefined}
  ]);
});

for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps story complex size export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("ABC אבג 123.", 20)), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-size-complex="20pt"')) {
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
      for (const story of inspect(await readFuseFile(backing, "/source.odt"))) assert.deepEqual(story, [{text: "ABC אבג 123.", complex: "20pt"}]);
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
