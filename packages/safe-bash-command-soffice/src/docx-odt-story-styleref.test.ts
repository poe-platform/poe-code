import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-story-styleref/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind: string) {
  const entries = readZipArchiveEntries(output);
  const root = parseXml(decode(entries.get("styles.xml")), {retainContent: true}), nodes = [...elements(root)];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  return {nodes, story, fields: [...elements(story)].filter(node => node.name === "loext:style-ref"), content: decode(entries.get("content.xml"))};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Live reference identity matters; the final-page cache is not a page-resolution oracle.
for (const reference of references) it(`retains live story STYLEREF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-styleref/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {nodes, story, fields, content} = inspect(files.get("/source.odt")!, reference.story);
  assert.deepEqual(fields.map(node => ({name: attr(node, "text:ref-name"), format: attr(node, "text:reference-format")})), reference.fields);
  assert.ok(text(story).includes("Chapter:"));
  assert.equal(content.includes("loext:style-ref"), false);
  const body = [...elements(parseXml(content, {retainContent: true}))];
  for (const field of fields) {
    const named = nodes.find(node => node.name === "style:style" && attr(node, "style:display-name") === attr(field, "text:ref-name"))!;
    assert.ok(named, "preserves the selected named paragraph style");
    const heading = body.find(node => (node.name === "text:p" || node.name === "text:h") && text(node) === "Overview")!;
    const automatic = body.find(node => node.name === "style:style" && attr(node, "style:name") === attr(heading, "text:style-name"))!;
    assert.equal(attr(automatic, "style:parent-style-name"), attr(named, "style:name"));
  }
});

for (const route of ["command", "file"] as const) it(`exports story STYLEREF through the ${route} route`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-styleref/custom-footer-complex.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), args = ["--convert-to", "odt", "/source.docx"];
  let diagnostic = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt"), "footer").fields.map(node => attr(node, "text:ref-name")), ["Section Title"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
function source(complex: boolean, instruction = 'STYLEREF "R&D <Name>" \\* MERGEFORMAT', cache = "Old result") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cached = run(`<w:t xml:space="preserve">${escape(cache.slice(0, 3))}</w:t>`, "<w:b/>") + run(`<w:t xml:space="preserve">${escape(cache.slice(3))}</w:t>`, "<w:b/>");
  const field = complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText>${escape(instruction.slice(0, 8))}</w:instrText>`) + run(`<w:instrText>${escape(instruction.slice(8))}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + cached + run('<w:fldChar w:fldCharType="end"/>', "<w:i/>")
    : `<w:fldSimple w:instr="${escape(instruction)}">${cached}</w:fldSimple>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("<w:t>Body</w:t>")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${run('<w:t xml:space="preserve">Before </w:t>')}${field}${field}${run('<w:t xml:space="preserve"> After</w:t>', complex ? "<w:i/>" : "<w:b/>")}<w:fldSimple w:instr="PAGE">${run("<w:t>99</w:t>")}</w:fldSimple></w:p></w:hdr>`)
  });
}
for (const complex of [false, true]) it(`retains story field boundaries, cache and formatting (${complex})`, async () => {
  const files = new Map([["/source.docx", source(complex)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story, fields} = inspect(files.get("/source.odt")!, "header");
  assert.equal(fields.length, 2);
  assert.equal(text(story), "Before Old resultOld result After1");
  for (const field of fields) {
    assert.equal(text(field), "Old result");
    assert.equal(field.children.length, 0);
    assert.equal(attr(field, "text:ref-name"), "R&D <Name>");
    const span = nodes.find(node => node.children.includes(field))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), complex ? "normal" : "bold");
    assert.equal(attr(properties, "fo:font-style"), complex ? "italic" : "normal");
  }
});

for (const complex of [false, true]) it(`preserves empty and whitespace-sensitive story caches (${complex})`, async () => {
  for (const cache of ["", " A  & <B> Ω "]) {
    const files = new Map([["/source.docx", source(complex, ' styleref "Family Name" \\* mergeformat '.padEnd(256), cache)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {story, fields} = inspect(files.get("/source.odt")!, "header");
    assert.equal(fields.length, 2);
    assert.equal(text(story), `Before ${cache}${cache} After1`);
    for (const field of fields) {
      assert.equal(attr(field, "text:ref-name"), "Family Name");
      assert.equal(text(field), cache);
      assert.equal(field.children.length, 0);
    }
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps style reference story export atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-styleref/footer-complex-two-headings.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<loext:style-ref")) {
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

for (const complex of [false, true]) it(`rejects unsupported and oversized story style reference instructions atomically (${complex})`, async () => {
  for (const instruction of ['STYLEREF', 'STYLEREF ""', 'STYLEREF "Unclosed', 'STYLEREF "Name"extra', 'STYLEREF Name extra', 'STYLEREF Name \\n', 'STYLEREF 1', 'STYLEREF "1"', 'STYLEREF Name'.padEnd(257)]) {
    const input = source(complex, instruction), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("bounds style reference story caches during collection", async () => {
  const input = source(true, undefined, "cache ".repeat(10000));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.equal(files.has("/source.odt"), false);
});
