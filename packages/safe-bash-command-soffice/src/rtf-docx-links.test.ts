import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-links.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const relationships = parts.has("word/_rels/document.xml.rels") ? parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children : [];
  assert.equal(new Set(relationships.map(node => attr(node, "Id"))).size, relationships.length);
  return {
    links: nodes.filter(node => node.localName === "hyperlink").map(node => {
      const relation = relationships.find(relation => attr(relation, "Id") === attr(node, "r:id"))!;
      assert.ok(relation);
      assert.equal(attr(relation, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink");
      assert.equal(attr(relation, "TargetMode"), "External");
      return {label: [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""), target: attr(relation, "Target")};
    }),
    paragraphs: nodes.filter(node => node.localName === "p").map(node => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""))
  };
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only external links are qualified.
for (const route of ["sync", "command"] as const) for (const sample of cases)
it(`retains recorded DOCX link targets and labels: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, route);
  assert.deepEqual(inspect(output), {links: sample.links, paragraphs: sample.paragraphs});
  const files = new Map([["/linked.docx", output]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/linked.docx"], files).exitCode, 0);
  const display = PdfDocument.load(files.get("/linked.pdf")!).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.annotations.map(annotation => annotation.uri), sample.links.map(link => link.target));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.paragraphs.join(""));
});
for (const route of ["async", "file"] as const) it(`exposes editable hyperlinks through the ${route} API`, async () => {
  const sample = cases[1]!;
  assert.deepEqual(inspect(await convert(encode(sample.rtf), route)), {links: sample.links, paragraphs: sample.paragraphs});
});

for (const route of ["sync", "command"] as const) it(`keeps adjacent destinations and run boundaries separate (${route})`, async () => {
  const input = encode(String.raw`{\rtf1{\header Header}{\footer Footer}Before\tab {\field{\*\fldinst HYPERLINK "https://example.com/first?a=1&b=2"}{\fldrslt FI{\b RS}T}}{\field{\*\fldinst HYPERLINK "https://example.com/second"}{\fldrslt SECOND}} After.\par RESET.}`);
  assert.deepEqual(inspect(await convert(input, route)), {links: [
    {label: "FIRST", target: "https://example.com/first?a=1&b=2"}, {label: "SECOND", target: "https://example.com/second"}
  ], paragraphs: ["BeforeFIRSTSECOND After.", "RESET."]});
});

it("cancels hyperlink serialization without publishing output or retaining scratch storage", async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel hyperlink");
  const input = encode(cases[1]!.rtf), saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<Relationship Id="link')) {serialized = true; controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks}), error => error === failure);
    assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});

it("streams long relationship targets in bounded chunks without leaking link ownership", async t => {
  const target = "https://example.com/?" + "a&b=".repeat(5000);
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst HYPERLINK "${target}"}{\fldrslt LINK}} After.\par RESET.}`);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  assert.deepEqual(inspect(await convert(input, "command")), {links: [{label: "LINK", target}], paragraphs: ["Before LINK After.", "RESET."]});
});
