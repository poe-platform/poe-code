import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-story-ask/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
function inspect(output: Uint8Array, kind = "header") {
  const entries = readZipArchiveEntries(output);
  const root = parseXml(decode(entries.get("styles.xml")), {retainContent: true}), nodes = [...elements(root)];
  const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  const fields = [...elements(story)];
  return {root, nodes, body, story, inputs: fields.filter(node => node.name === "text:variable-input"), fields};
}

// Recorded actual LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Story REF caches are Grace at save time; body REF caches retain Old customer.
// Actual answer-only edits and DOCX/PDF rereads demonstrate that the input and
// reference remain live. These tests use recorded exports, never a live oracle.
for (const reference of references) it(`retains named story ASK metadata: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-ask/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, body, story, fields, inputs} = inspect(await readFuseFile(fs, "/output/source.odt"), reference.story);
    for (const [kind, expected] of Object.entries(reference.fields))
      assert.deepEqual(fields.filter(node => node.name === `text:${kind}`).map(node => ({attributes: attributes(node), cache: text(node)})), expected);
    assert.deepEqual(body.filter(node => node.name === "text:variable-decl").map(attributes), reference.declarations);
    assert.equal(nodes.filter(node => node.name === "text:variable-input").length, 1);
    assert.equal(body.filter(node => ["text:variable-input", "text:variable-get", "text:variable-set"].includes(node.name)).length, 0);
    assert.equal(inputs[0]!.children.length, 0);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(text(story), "Field 1:  End." + (reference.fields["variable-get"].length ? "Field 2: Grace Hopper End." : ""));
    assert.deepEqual(body.filter(node => node.name === "text:p").map(text), ["Body page one.", "Body page two."]);
    for (const field of fields.filter(node => ["text:variable-input", "text:variable-get"].includes(node.name))) {
      const span = nodes.find(node => node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(story: string, body = run("Body"), footer = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${body}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/>${footer ? '<w:footerReference w:type="default" r:id="footer"/>' : ""}</w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships>' + ["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("") + '</Relationships>'),
    "word/header.xml": encode(`<w:hdr ${ns}><w:p>${story}</w:p></w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${footer}</w:p></w:ftr>`)
  });
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.odt")!;
}

for (const complex of [false, true]) it(`keeps story inputs distinct and shares live SET/REF identity (${complex})`, async () => {
  const output = await convert(document(run("Before ", "<w:i/>")
    + field('ASK Customer "First prompt"', run("Grace ", "<w:i/>") + run("Hopper", '<w:b/><w:color w:val="123456"/>'), complex)
    + field('ASK Customer "Second prompt" \\d "Ada Lovelace"', run("Katherine Johnson", '<w:b/><w:color w:val="123456"/>'), complex)
    + run(" Between ") + field('REF Customer', run("Old customer"), complex)
    + field('SET Customer "Updated"', run("Stale SET"), complex)
    + field('REF Customer', run("Another cache"), complex) + run(" After", "<w:i/>"),
    field('ASK Customer "Body prompt"', run("Body answer"), false) + field('REF Customer', run("Body cache"), false),
    field('ASK Customer "Footer prompt"', run("Footer answer"), true) + field('REF Customer', run("Footer cache"), true)));
  const {nodes, body, story, inputs, fields} = inspect(output);
  assert.deepEqual(inputs.map(node => [attr(node, "text:name"), attr(node, "text:description"), attr(node, "office:string-value"), text(node)]), [
    ["Customer", '"First prompt"', "Grace Hopper", ""], ["Customer", '"Second prompt" ', "Katherine Johnson", ""]
  ]);
  assert.deepEqual(fields.filter(node => node.name === "text:variable-get").map(node => [attr(node, "text:name"), text(node)]), [["Customer", "Updated"], ["Customer", "Updated"]]);
  assert.equal(text(story), "Before  Between UpdatedUpdated After");
  assert.equal(text(inspect(output, "footer").story), "Footer answer");
  assert.equal(body.filter(node => node.name === "text:variable-decl").length, 1);
  assert.deepEqual(body.filter(node => node.name === "text:variable-input").map(node => attr(node, "office:string-value")), ["Body answer"]);
  assert.deepEqual(body.filter(node => node.name === "text:variable-get").map(text), ["Body cache"]);
  for (const input of inputs) {
    const span = nodes.find(node => node.children.includes(input))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), "bold");
    assert.equal(attr(properties, "fo:color"), "#123456");
  }
});

for (const complex of [false, true]) for (const answer of ["", 'Zoë & <name> "quoted"\tline\n🙂é', "Katherine Johnson"])
it(`retains the current story answer instead of its authored default (${complex}, ${answer.length})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {inputs, fields, story} = inspect(await convert(document(field('ASK Customer "Customer name" \\d "Ada Lovelace"', run(answer.slice(0, 5)) + run(answer.slice(5)), complex)
    + field('REF Customer', run("Old customer"), complex))));
  assert.equal(inputs.length, 1);
  assert.equal(attr(inputs[0]!, "office:string-value"), answer);
  assert.equal(attr(inputs[0]!, "text:formula"), `ooow:${answer}`);
  assert.equal(text(inputs[0]!), "");
  assert.deepEqual(fields.filter(node => node.name === "text:variable-get").map(node => [attr(node, "text:name"), text(node)]), [["Customer", answer]]);
  assert.equal(text(story), answer);
});

for (const complex of [false, true]) it(`rejects oversized story answers and malformed instructions atomically (${complex})`, async () => {
  for (const [instruction, answer] of [['ASK Customer "Prompt"', "Wide ".repeat(15000)], ['ASK', "Answer"], ['ASK "" "Prompt"', "Answer"], ['ASK Customer "' + "x".repeat(257) + '"', "Answer"]]) {
    const input = document(field(instruction!, run(answer!), complex)), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("header/footer"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story ASK output atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field('ASK Customer "Customer name"', run("Grace Hopper"), true) + field("REF Customer", run("Old customer"), true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare();
    if (decode(bytes).includes("<text:variable-input")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
