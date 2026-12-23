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
function document(runs: string, styles = "", table = false): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${runs}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
const border = (style: string, size = 12, space = 3) => `<w:bdr w:val="${style}" w:sz="${size}" w:space="${space}" w:color="0044CC"/>`;
const run = (value: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:color w:val="000000"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "color"), "#000000");
    return {text: text(span), border: attr(properties, "border"), padding: attr(properties, "padding"), widths: attr(properties, "border-line-width")};
  });
}
function expected(style: string, border?: string, padding?: string, widths?: string) {
  return style === "plain" ? [{text: "Before Box After", border, padding, widths}] : [
    {text: "Before ", border: undefined, padding: undefined, widths: undefined},
    {text: "Box", border, padding, widths},
    {text: " After", border: undefined, padding: undefined, widths: undefined}
  ];
}

// LibreOffice WASM converter 2.7.2 controls: none/nil retain a separate span;
// double reserves three 1.5pt components, rather than one 1.5pt stroke.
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
] as const) it(`preserves ${style} character border, width ${size}, padding ${space} in ODT`, async () => {
  const input = document(run("Before ") + run("Box", style === "plain" ? "" : border(style, size, space)) + run(" After"));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), expected(style, paint, padding, widths));
  assert.deepEqual(input, original);
});

it("keeps inherited borders and explicit resets in streamed table cells", async () => {
  const value = " café 🙂 ".repeat(2000);
  const input = document(run("Before ") + run(value, '<w:rStyle w:val="Child"/>') +
    run("None", `<w:rStyle w:val="Child"/>${border("none")}`) +
    run("Nil", `<w:rStyle w:val="Child"/>${border("nil")}`) + run(" After"),
  `<w:style w:type="character" w:styleId="Base"><w:rPr>${border("double")}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`, true);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Before ", border: undefined, padding: undefined, widths: undefined},
    {text: value, border: undefined, padding: undefined, widths: undefined},
    {text: "NoneNil", border: "none", padding: "0pt", widths: undefined},
    {text: " After", border: undefined, padding: undefined, widths: undefined}
  ]);
  const styles = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml"))))];
  const base = styles.find(node => node.localName === "style" && attr(node, "display-name") === "Base")!;
  const child = styles.find(node => node.localName === "style" && attr(node, "display-name") === "Child")!;
  assert.equal(attr(child, "parent-style-name"), attr(base, "name"));
  const properties = base.children.find(node => node.localName === "text-properties")!;
  assert.equal(attr(properties, "border"), "4.5pt double #0044cc");
  assert.equal(attr(properties, "padding"), "3pt");
  assert.equal(attr(properties, "border-line-width"), "1.5pt 1.5pt 1.5pt");
});
for (const mode of ["file", "command", "storage", "cancel storage"] as const) it(`keeps character border export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("Before ") + run("Box", border("double", 12, 3)) + run(" After")), saved = encode("previous ODT"), scratch = new Set<unknown>();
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), expected("double", "4.5pt double #0044cc", "3pt", "1.5pt 1.5pt 1.5pt"));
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
