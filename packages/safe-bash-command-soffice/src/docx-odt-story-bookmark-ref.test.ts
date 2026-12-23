import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-story-bookmark-ref/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind = "header") {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  const body = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  return {nodes, story, body, fields: [...elements(story)].filter(node => node.name === "text:bookmark-ref")};
}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-bookmark-ref/${name}.docx`, import.meta.url)));

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Writer keeps REF live in the named story with its original cache. Its recorded
// rereads restore REF in DOCX and follow Target -> Revised in the body bookmark.
for (const expected of reference) it(`preserves the recorded live story reference: ${expected.name}`, async () => {
  const input = fixture(expected.name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const {story, fields, body} = inspect(await readFuseFile(fs, "/output/input.odt"), expected.story);
    assert.deepEqual(fields.map(node => ({target: attr(node, "text:ref-name"), format: attr(node, "text:reference-format"), cache: text(node)})), expected.fields);
    assert.equal(text(story), expected.text);
    assert.ok(!text(story).includes("Target phrase"));
    assert.equal(body.filter(node => node.name === "text:bookmark-ref").length, 0);
    assert.deepEqual(body.filter(node => ["text:bookmark-start", "text:bookmark-end"].includes(node.name)).map(node => [node.name, attr(node, "text:name")]),
      [["text:bookmark-start", "Topic"], ["text:bookmark-end", "Topic"]]);
    assert.deepEqual(body.filter(node => node.name === "text:p").map(text), ["Body page 1.", "Before target Target phrase after target."]);
    const files = new Map([["/input.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/input.txt"), encode("\ufeffBody page 1.\nBefore target Target phrase after target.\n"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/><w:color w:val="008000"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(story: string, body = run("Body")) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${body}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${story}</w:p></w:hdr>`)
  });
}

for (const complex of [false, true]) it(`preserves escaped, adjacent and empty story bookmark references with closure formatting (${complex})`, async t => {
  const cache = '  R&D <old> "reference"\t🚀\nNext\r  ';
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const input = document(run("Before ") + field('REF "A&é" \\* MERGEFORMAT', run(cache.slice(0, 8), "<w:b/>") + run(cache.slice(8), '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field("REF Other", run("Second"), complex) + run(" After") + '</w:p><w:p>' + field("REF Empty", "", complex));
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, fields, story} = inspect(files.get("/input.odt")!);
  assert.deepEqual(fields.map(node => attr(node, "text:ref-name")), ["A&é", "Other", "Empty"]);
  assert.deepEqual(fields.map(text), [cache, "Second", ""]);
  assert.ok(fields.every(node => node.children.length === 0));
  assert.equal(text(story), "Before " + cache + "Second After");
  const span = nodes.find(node => node.children.includes(fields[0]!))!;
  assert.equal(span.name, "text:span");
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:color"), complex ? "#008000" : undefined);
  assert.equal(attr(properties, "fo:font-weight"), "bold");
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const complex of [false, true]) it(`distinguishes bookmark identity from story string variables (${complex})`, async () => {
  const input = document(field('REF Topic', run("Bookmark cache"), complex)
    + field('SET Topic "Assigned"', run("Hidden cache"), complex)
    + field('REF Topic', run("Variable cache"), complex)
    + field('REF topic', run("Case-sensitive bookmark"), complex)
    + field('REF Missing', "", complex),
  '<w:bookmarkStart w:id="0" w:name="Topic"/>' + run("Target phrase") + '<w:bookmarkEnd w:id="0"/>');
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {story, fields} = inspect(files.get("/input.odt")!);
  assert.deepEqual(fields.map(node => [attr(node, "text:ref-name"), text(node)]),
    [["Topic", "Bookmark cache"], ["topic", "Case-sensitive bookmark"], ["Missing", ""]]);
  const variables = [...elements(story)].filter(node => node.name === "text:variable-get");
  assert.deepEqual(variables.map(node => [attr(node, "text:name"), text(node)]), [["Topic", "Assigned"]]);
});

for (const complex of [false, true]) it(`rejects malformed and oversized story references atomically (${complex})`, async () => {
  for (const instruction of ["REF", 'REF "Topic', "REF Topic extra", "REF Topic \\x", "REF Topic".padEnd(257)]) {
    const input = document(field(instruction, run("Cache"), complex)), saved = encode("previous ODT");
    const files = new Map([["/input.docx", input], ["/input.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(files.get("/input.odt"), saved);
  }
});

it("bounds bookmark reference caches and keeps PDF and RTF evaluation separate", async () => {
  const saved = encode("previous output");
  for (const [format, cache] of [["odt", "Wide ".repeat(15000)], ["pdf", "Old reference"], ["rtf", "Old reference"]] as const) {
    const input = document(field("REF Topic", run(cache), true));
    const files = new Map([["/input.docx", input], [`/input.${format}`, saved]]);
    const result = await runSofficeCli(["--convert-to", format, "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(format === "odt" ? "does not fit on the page" : "field instruction"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(files.get(`/input.${format}`), saved);
  }
});

for (const mode of ["storage failure", "cancel field", "cancel publication", "output limit"] as const)
it(`keeps story bookmark reference output atomic and releases scratch storage on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("header-ref-complex-target-later"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<text:bookmark-ref")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await backing.destroy();}
});
