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
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p>${runs}</w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${runs}</w:p></w:ftr>`)
  });
}
const border = (style: string, size = 12, space = 3) => `<w:bdr w:val="${style}" w:sz="${size}" w:space="${space}" w:color="0044CC"/>`;
const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="000000"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true})),
    ...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const runs = (root: XmlElement) => [...elements(root)].filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "color"), "#000000");
    return {text: text(span), border: attr(properties, "border"), padding: attr(properties, "padding"), widths: attr(properties, "border-line-width")};
  });
  assert.deepEqual(runs(nodes.find(node => node.localName === "document-content")!), [{text: "Body", border: undefined, padding: undefined, widths: undefined}]);
  const header = runs(nodes.find(node => node.localName === "header")!);
  assert.deepEqual(runs(nodes.find(node => node.localName === "footer")!), header);
  return header;
}
function expected(style: string, border?: string, padding?: string, widths?: string) {
  return style === "plain" ? [{text: "Before Box After", border, padding, widths}] : [
    {text: "Before ", border: undefined, padding: undefined, widths: undefined},
    {text: "Box", border, padding, widths},
    {text: " After", border: undefined, padding: undefined, widths: undefined}
  ];
}

// Recorded LibreOffice WASM 2.7.2 header/footer controls: none/nil need
// explicit no-paint properties, not just a separate identically styled span.
// Double reserves three 1.5pt components, rather than one 1.5pt stroke.
for (const [style, size, space, paint, padding, widths] of [
  ["plain", 12, 3, undefined, undefined, undefined],
  ["none", 12, 3, "none", "0pt", undefined],
  ["nil", 12, 3, "none", "0pt", undefined],
  ["single", 4, 0, "0.5pt solid #0044cc", "0pt", undefined],
  ["single", 4, 3, "0.5pt solid #0044cc", "3pt", undefined],
  ["single", 12, 0, "1.5pt solid #0044cc", "0pt", undefined],
  ["single", 12, 3, "1.5pt solid #0044cc", "3pt", undefined],
  ["double", 12, 3, "4.5pt double #0044cc", "3pt", "1.5pt 1.5pt 1.5pt"],
  ["dotted", 12, 3, "1.5pt dotted #0044cc", "3pt", undefined],
  ["dashed", 12, 3, "1.5pt dashed #0044cc", "3pt", undefined]
] as const) it(`preserves ${style} header/footer character border, width ${size}, padding ${space} in ODT`, async () => {
  const input = document(run("Before ") + run("Box", style === "plain" ? "" : border(style, size, space)) + run(" After"));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected(style, paint, padding, widths));
  assert.deepEqual(input, original);
});

it("preserves inherited story borders without bordering surrounding text", async () => {
  const input = document(run("Before ") + run("Box", '<w:rStyle w:val="Child"/>') + run(" After"),
    `<w:style w:type="character" w:styleId="Base"><w:rPr>${border("double")}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected("double", "4.5pt double #0044cc", "3pt", "1.5pt 1.5pt 1.5pt"));
});
for (const reset of ["none", "nil"] as const)
for (const inherited of [false, true]) it(`retains ${inherited ? "inherited" : "direct"} ${reset} resets of enabled story borders`, async () => {
  const input = document(run("Before ") + run("Box", `<w:rStyle w:val="Child"/>${inherited ? "" : border(reset)}`) + run(" After"),
    `<w:style w:type="character" w:styleId="Base"><w:rPr>${border("double")}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/>${inherited ? `<w:rPr>${border(reset)}</w:rPr>` : ""}</w:style>`);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected(reset, "none", "0pt"));
});
for (const style of ["double", "none"] as const)
for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps story character border export bounded and publication atomic (${style}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("Before ") + run("Box", border(style, 12, 3)) + run(" After")), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('loext:border=')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), style === "none" ? expected(style, "none", "0pt") : expected(style, "4.5pt double #0044cc", "3pt", "1.5pt 1.5pt 1.5pt"));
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
