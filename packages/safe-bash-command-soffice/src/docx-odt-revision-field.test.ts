import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  return {parts, nodes, fields: nodes.filter(node => node.name === "text:editing-cycles"), body: text(nodes.find(node => node.name === "office:text")!)};
}
async function convert(input: Uint8Array, mode: "map" | "file" | "command", from = "docx", to = "odt") {
  const original = input.slice(), args = ["--headless", "--convert-to", to, "--outdir", "/", `/source.${from}`];
  if (mode === "map") {
    const files = new Map([[`/source.${from}`, input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get(`/source.${from}`), original);
    return files.get(`/source.${to}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/source.${from}`, input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/source.${from}`), original);
    return await readFuseFile(fs, `/source.${to}`);
  } finally {await fs.destroy();}
}

// Recorded from Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Both instructions become
// text:editing-cycles; rereading uses meta:editing-cycles, even with a stale cache.
const cases = ["direct-simple", "direct-complex", "direct-stale", "property-simple", "property-complex", "property-stale", "literal-original", "literal-changed"];
for (const mode of ["map", "file", "command"] as const) for (const name of cases)
it(`retains revision fields and literal numbers: ${mode} ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-revision-field/${name}.docx`, import.meta.url)));
  const {parts, fields, body, nodes} = inspect(await convert(input, mode));
  const literal = name.startsWith("literal"), cache = name.endsWith("stale") ? "999" : name === "literal-changed" ? "42" : "7";
  assert.equal(fields.length, literal ? 0 : 1);
  assert.equal(body, `Before ${cache} After`);
  if (!literal) {
    assert.equal(text(fields[0]!), cache);
    assert.notEqual(attr(fields[0]!, "text:fixed"), "true");
  }
  const metadata = [...elements(parseXml(decode(parts.get("meta.xml")), {retainContent: true}))];
  assert.equal(text(metadata.find(node => node.name === "meta:editing-cycles")!), "7");
  const control = inspect(await convert(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-revision-field/literal-original.docx", import.meta.url))), "map"));
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const controlStyles = [...elements(parseXml(decode(control.parts.get("styles.xml")), {retainContent: true}))];
  assert.deepEqual(styles.filter(node => node.name === "style:page-layout"), controlStyles.filter(node => node.name === "style:page-layout"));
  const controlProperties = control.nodes.filter(node => node.name === "style:text-properties");
  for (const properties of nodes.filter(node => node.name === "style:text-properties")) assert.ok(controlProperties.some(control => JSON.stringify(control) === JSON.stringify(properties)));
  if (mode !== "map") return;
  for (const revision of ["7", "42"]) {
    parts.set("meta.xml", encode(decode(parts.get("meta.xml")).replace("<meta:editing-cycles>7</meta:editing-cycles>", `<meta:editing-cycles>${revision}</meta:editing-cycles>`)));
    const pdf = PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)), "file", "odt", "pdf"));
    assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), `Before${literal ? cache : revision}After`);
  }
});

const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`),
  "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><cp:revision>42</cp:revision></cp:coreProperties>')
});
for (const complex of [false, true]) it(`keeps revision ranges and split cache formatting (${complex})`, async () => {
  const cached = run("9", "<w:b/>") + run("99", '<w:i/><w:color w:val="125678"/>');
  const field = (fixed: boolean) => complex
    ? `<w:r><w:fldChar w:fldCharType="begin" w:fldLock="${fixed}"/></w:r><w:r><w:instrText> DOCPROPERTY </w:instrText></w:r><w:r><w:instrText>"RevisionNumber" \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cached}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr=" revnum \\* MERGEFORMAT " w:fldLock="${fixed}">${cached}</w:fldSimple>`;
  const output = await convert(document(run("Before ") + field(true) + field(false) + run(" literal 7 After")), "map");
  const {fields, nodes, body} = inspect(output);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(text), ["999", "999"]);
  assert.equal(attr(fields[0]!, "text:fixed"), "true");
  assert.notEqual(attr(fields[1]!, "text:fixed"), "true");
  assert.equal(body, "Before 999999 literal 7 After");
  for (const field of fields) {
    const fixed = attr(field, "text:fixed") === "true";
    if (fixed) {
      assert.equal(field.children.length, 0);
      assert.equal(field.content.filter(part => part.kind === "text").map(part => part.text).join(""), "999");
    }
    const spans = fixed ? nodes.filter(node => node.name === "text:span" && node.children.includes(field)) : [...elements(field)].filter(node => node.name === "text:span");
    const properties = spans.map(span => nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children[0]!);
    assert.equal(properties.length, fixed ? 1 : 2);
    assert.equal(attr(properties[0]!, "fo:font-weight"), fixed ? "normal" : "bold");
    if (fixed) {
      assert.equal(attr(properties[0]!, "fo:font-style"), complex ? "normal" : "italic");
      assert.equal(attr(properties[0]!, "fo:color") ?? "#000000", complex ? "#000000" : "#125678");
    } else {
      assert.equal(attr(properties[1]!, "fo:font-style"), "italic");
      assert.equal(attr(properties[1]!, "fo:color"), "#125678");
    }
  }
  const pdf = PdfDocument.load(await convert(output, "file", "odt", "pdf"));
  assert.equal(pdf.getPage(0).extractText().replaceAll(" ", "").trim(), "Before99942literal7After");
});

for (const mode of ["storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps revision field publication bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(`<w:fldSimple w:instr="REVNUM">${run("9".repeat(17000))}</w:fldSimple>`), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:editing-cycles>")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
