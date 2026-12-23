import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-hyperlink-fields/story-reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function inspect(output: Uint8Array, part = "styles.xml") {
  return [...elements(parseXml(decode(readZipArchiveEntries(output).get(part)), {retainContent: true}))];
}
function fixture(file: string): Uint8Array {
  const directory = file.includes("element") ? "docx-story-external-links" : "docx-odt-hyperlink-fields";
  return new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${file}`, import.meta.url)));
}

for (const expected of reference.cases) it(`matches recorded WASM story field links: ${expected.file}`, async () => {
  const input = fixture(expected.file), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous"));
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/source.odt"), nodes = inspect(output);
    const story = nodes.find(node => node.name === `style:${expected.story}`)!;
    assert.ok(story);
    assert.equal(text(story), expected.text);
    const links = [...elements(story)].filter(node => node.name === "text:a");
    assert.deepEqual(links.map(node => ({href: attr(node, "xlink:href"), text: text(node)})), expected.links);
    assert.equal(nodes.filter(node => node.name === "text:a").length, links.length);
    const body = inspect(output, "content.xml");
    assert.equal(body.filter(node => node.name === "text:a").length, 0);
    assert.deepEqual(body.filter(node => node.name === "text:bookmark-start" || node.name === "text:bookmark-end")
      .map(node => [node.name, attr(node, "text:name")]), [["text:bookmark-start", "Topic"], ["text:bookmark-end", "Topic"]]);
    const destination = body.find(node => node.name === "text:p" && text(node) === "Before target Destination after target.")!;
    const start = destination.children.findIndex(node => node.name === "text:bookmark-start");
    const end = destination.children.findIndex(node => node.name === "text:bookmark-end");
    assert.ok(start >= 0 && end > start);
    assert.equal(destination.children.slice(start + 1, end).map(text).join(""), "Destination");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
const field = (instruction: string, result: string, complex: boolean) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + `<w:r><w:instrText>${escape(instruction.slice(0, 7))}</w:instrText></w:r>`
    + `<w:r><w:instrText>${escape(instruction.slice(7))}</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>`
    + result + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : `<w:fldSimple w:instr="${escape(instruction)}">${result}</w:fldSimple>`;
function document(story: string, contents: string): Uint8Array {
  const parts = readZipArchiveEntries(fixture(story === "header" ? "external-header-simple.docx" : "external-footer-complex.docx"));
  const path = [...parts.keys()].find(name => name.startsWith("word/") && name.includes(story) && name.endsWith(".xml"))!;
  assert.ok(path);
  const tag = story === "header" ? "hdr" : "ftr";
  parts.set(path, encode(`<w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${contents}</w:${tag}>`));
  return createStoredZipArchive(Object.fromEntries(parts));
}

for (const story of ["header", "footer"]) for (const complex of [false, true])
it(`retains styled result ranges, empty fields and adjacent links in ${story} tables (${complex})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const uri = "https://example.org/café?q=one&lang=en#part";
  const input = document(story, '<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p>' + run("Before ")
    + field(`HYPERLINK "${uri}"`, run("Open ", '<w:b/><w:color w:val="123456"/>') + run("guide", '<w:i/><w:u w:val="double"/>'), complex)
    + field('HYPERLINK "https://example.org/other"', run("Second"), complex)
    + field('HYPERLINK "https://example.org/empty"', "", complex) + run(" after.")
    + '</w:p></w:tc></w:tr></w:tbl>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = inspect(files.get("/source.odt")!), links = nodes.filter(node => node.name === "text:a");
  assert.deepEqual(links.map(node => [attr(node, "xlink:href"), text(node)]), [[uri, "Open guide"], ["https://example.org/other", "Second"]]);
  assert.equal(text(nodes.find(node => node.name === `style:${story}`)!), "Before Open guideSecond after.");
  const properties = links[0]!.children.map(span => nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "fo:font-weight"), "bold");
  assert.equal(attr(properties[0]!, "fo:color"), "#123456");
  assert.equal(attr(properties[1]!, "fo:font-style"), "italic");
  assert.equal(attr(properties[1]!, "style:text-underline-type"), "double");
  assert.deepEqual(files.get("/source.docx"), input);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const complex of [false, true]) it(`rejects malformed and oversized story instructions atomically (${complex})`, async () => {
  for (const instruction of ['HYPERLINK "unterminated', 'HYPERLINK \\l', 'HYPERLINK "url" \\unknown', 'HYPERLINK "url"'.padEnd(257)]) {
    const input = document("header", '<w:p>' + field(instruction, run("Cache"), complex) + '</w:p>');
    const saved = encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.odt"), saved);
    assert.deepEqual(files.get("/source.docx"), input);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story field output atomic and releases scratch storage (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = fixture("external-footer-complex.docx"), saved = encode("previous ODT");
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:a ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
