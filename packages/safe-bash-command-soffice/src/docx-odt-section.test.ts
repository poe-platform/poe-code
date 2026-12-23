import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
type Story = "body" | "header" | "footer";
function field(complex: boolean, cache = run("77"), instruction = " SECTION ") {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + escape(instruction.slice(0, 4)) + '</w:instrText></w:r><w:r><w:instrText>' + escape(instruction.slice(4)) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(kind: Story, content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${content}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${kind === "body" ? paragraph : '<w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:' + kind + 'Reference w:type="default" r:id="story"/></w:sectPr>'}</w:body></w:document>`),
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
      "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${paragraph}</w:${kind === "header" ? "hdr" : "ftr"}>`)
    })
  });
}
function inspect(output: Uint8Array, kind: Story) {
  const root = parseXml(decode(readZipArchiveEntries(output).get(kind === "body" ? "content.xml" : "styles.xml")), {retainContent: true});
  const fields: {instruction: string | undefined; result: string}[] = [], spans: {text: string; style: string | undefined}[] = [], nodes: XmlElement[] = [];
  let body = "", start: number | undefined;
  const boundaries: string[] = [];
  function walk(node: XmlElement) {
    nodes.push(node);
    if (node.name === "field:fieldmark-start") {
      assert.equal(start, undefined);
      assert.equal(attr(node, "field:type"), "vnd.oasis.opendocument.field.UNHANDLED");
      const parameters = Object.fromEntries(node.children.map(child => [attr(child, "field:name"), attr(child, "field:value")]));
      assert.equal(parameters["vnd.oasis.opendocument.field.id"], "65");
      fields.push({instruction: parameters["vnd.oasis.opendocument.field.code"], result: ""});
      boundaries.push("start");
    } else if (node.name === "field:fieldmark-separator") {start = body.length; boundaries.push("separator");}
    else if (node.name === "field:fieldmark-end") {
      assert.notEqual(start, undefined);
      fields.at(-1)!.result = body.slice(start); start = undefined; boundaries.push("end");
    } else if (node.name === "text:s") body += " ".repeat(Number(attr(node, "text:c") ?? 1));
    else if (node.name === "text:tab") body += "\t";
    else if (node.name === "text:line-break") body += "\n";
    else {
      const before = body.length;
      for (const part of node.content) {
        if (part.kind === "element") walk(part);
        else if (part.kind === "text") body += part.text;
      }
      if (node.name === "text:span") spans.push({text: body.slice(before), style: attr(node, "text:style-name")});
    }
  }
  walk(root);
  assert.equal(start, undefined);
  assert.deepEqual(boundaries, fields.flatMap(() => ["start", "separator", "end"]));
  return {fields, body, spans, nodes};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.odt")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0):
// both encodings in all three stories export UNHANDLED/code SECTION/id 65,
// retaining cached 77. Independent WASM ODT-to-DOCX rereads restore SECTION.
for (const kind of ["body", "header", "footer"] as const) for (const complex of [false, true])
it(`retains SECTION identity and cache in ${kind} (${complex ? "complex" : "simple"})`, async () => {
  const result = inspect(await convert(source(kind, run("Before SECTION: ") + field(complex) + run(" After."))), kind);
  assert.deepEqual(result.fields, [{instruction: "SECTION", result: "77"}]);
  assert.equal(result.body, "Before SECTION: 77 After.");
});

for (const kind of ["body", "header", "footer"] as const) for (const complex of [false, true])
it(`preserves empty and adjacent SECTION boundaries and split cache styles in ${kind} (${complex})`, async () => {
  const result = inspect(await convert(source(kind, field(complex, "") + run("Before ") + field(complex, run("7", "<w:b/>") + run("7", "<w:i/>")) + field(complex, run("Other")) + run(" After") + field(complex, ""))), kind);
  assert.deepEqual(result.fields.map(value => value.result), ["", "77", "Other", ""]);
  assert.equal(result.body, "Before 77Other After");
  for (const [property, value] of [["fo:font-weight", "bold"], ["fo:font-style", "italic"]]) {
    const style = result.nodes.find(node => node.name === "style:style" && node.children.some(child => attr(child, property!) === value));
    assert.ok(style, property);
    assert.ok(result.spans.some(span => span.style === attr(style, "style:name") && span.text === "7"), property);
  }
});

for (const route of ["file", "command"] as const) it(`retains SECTION through the public ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source("header", field(true));
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt"), "header").fields, [{instruction: "SECTION", result: "77"}]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

it("keeps empty SECTION paragraphs and streamed Unicode caches without evaluating them", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  for (const complex of [false, true]) {
    assert.deepEqual(inspect(await convert(source("body", field(complex, ""))), "body").fields, [{instruction: "SECTION", result: ""}]);
    const cache = "x".repeat(16383) + "🚀 & <answer>\t  end\n";
    const result = inspect(await convert(source("body", run("Before ") + field(complex, run(cache)) + run(" After"))), "body");
    assert.deepEqual(result.fields, [{instruction: "SECTION", result: cache}]);
    assert.equal(result.body, `Before ${cache} After`);
  }
});

it("preserves the SECTION instruction and keeps neighboring pagination fields live", async () => {
  const instruction = 'SECTION \\* MERGEFORMAT';
  for (const kind of ["body", "header", "footer"] as const) {
    const result = inspect(await convert(source(kind, field(true, run("77"), instruction) + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES"))), kind);
    assert.deepEqual(result.fields, [{instruction, result: "77"}]);
    assert.equal(result.body, "7711");
    assert.deepEqual(result.nodes.filter(node => node.name === "text:page-number" || node.name === "text:page-count").map(node => node.name), ["text:page-number", "text:page-count"]);
  }
  for (const instruction of ["SECTIONOTHER", "SECTION".padEnd(257)]) {
    const result = inspect(await convert(source("body", field(true, run("77"), instruction))), "body");
    assert.deepEqual(result.fields, []);
    assert.equal(result.body, "77");
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps SECTION export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("body", field(true, run("x".repeat(16383) + "🚀 & <answer>"))), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("vnd.oasis.opendocument.field.UNHANDLED")) {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
