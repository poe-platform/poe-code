import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PDFDocument, PDFArray, PDFDict, PDFName} from "pdf-lib";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-local-links.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const relationships = parts.has("word/_rels/document.xml.rels") ? parseXml(decode(parts.get("word/_rels/document.xml.rels"))).children : [];
  assert.equal(new Set(relationships.map(node => attr(node, "Id"))).size, relationships.length);
  return {
    paragraphs: nodes.filter(node => node.localName === "p").map(text),
    links: nodes.filter(node => node.name === "w:hyperlink" || node.name === "text:a").map(node => {
      const anchor = attr(node, "w:anchor");
      if (anchor !== undefined) assert.equal(attr(node, "r:id"), undefined);
      const relation = relationships.find(relation => attr(relation, "Id") === attr(node, "r:id"));
      if (relation) assert.equal(attr(relation, "TargetMode"), "External");
      return {label: text(node), target: anchor !== undefined ? `#${anchor}` : attr(node, "xlink:href") ?? (relation && attr(relation, "Target"))};
    })
  };
}
type Route = "sync" | "async" | "file" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, format: string, route: Route) {
  const original = input.slice(), args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only link targets/labels and text
// are compared here: named RTF bookmark import is a separate contract.
for (const route of ["sync", "command"] as const) for (const sample of cases.filter(sample => route !== "sync" || sample.format === "docx"))
it(`retains recorded local RTF links: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(input, sample.format, route), sample.format), {paragraphs: sample.paragraphs, links: sample.links});
});

for (const route of ["sync", "command"] as const) for (const format of route === "sync" ? ["docx"] : ["docx", "odt"])
it(`keeps local targets, external targets and styled labels independent (${route}, ${format})`, async () => {
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst HYPERLINK \\l "First"}{\fldrslt FI{\b RS}T}}{\field{\*\fldinst HYPERLINK "https://example.com/reference"}{\fldrslt EXTERNAL}}{\field{\*\fldinst HYPERLINK "" \\l Second}{\fldrslt SECOND}} after.\par Reset.}`);
  const output = await convert(input, format, route);
  assert.deepEqual(inspect(output, format), {paragraphs: ["Before FIRSTEXTERNALSECOND after.", "Reset."], links: [
    {label: "FIRST", target: "#First"}, {label: "EXTERNAL", target: "https://example.com/reference"}, {label: "SECOND", target: "#Second"}
  ]});
  if (format === "docx") {
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
    const bold = nodes.filter(node => node.name === "w:r" && [...elements(node)].some(child => child.name === "w:b"));
    assert.deepEqual(bold.map(node => [...elements(node)].filter(child => child.name === "w:t").map(child => child.text).join("")), ["RS"]);
  }
});

for (const route of ["sync", "command"] as const)
it(`ignores missing, empty and malformed local targets (${route})`, async () => {
  const instructions = [String.raw`\\l`, String.raw`\\l ""`, String.raw`"" \\l`, String.raw`\\l "unterminated`, String.raw`\\long "Target"`, String.raw`\\o "tooltip"`];
  const input = encode(String.raw`{\rtf1 ` + instructions.map(instruction => String.raw`{\field{\*\fldinst HYPERLINK ${instruction}}{\fldrslt Label}}`).join(" ") + "}");
  assert.deepEqual(inspect(await convert(input, "docx", route), "docx"), {paragraphs: [instructions.map(() => "Label").join(" ")], links: []});
});
for (const route of ["async", "file"] as const) for (const format of ["docx", "odt"])
it(`retains local RTF links through the ${route} API (${format})`, async () => {
  const sample = cases.find(sample => sample.name === `${format}-forward`)!;
  assert.deepEqual(inspect(await convert(encode(sample.rtf), format, route), format), {paragraphs: sample.paragraphs, links: sample.links});
});

it("streams long local names across Unicode and storage boundaries", async t => {
  const name = "é".repeat(1022) + "😀&<>" + "target".repeat(1000);
  const instruction = String.raw`\u233?`.repeat(1022) + String.raw`\u-10179?\u-8704?&<>` + "target".repeat(1000);
  const input = encode(String.raw`{\rtf1 Before {\field{\*\fldinst HYPERLINK \\l "${instruction}"}{\fldrslt Link}} after}`);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  assert.deepEqual(inspect(await convert(input, "docx", "command"), "docx"), {
    paragraphs: ["Before Link after"], links: [{label: "Link", target: `#${name}`}]
  });
});

it("retains an editable local link independently of its bookmark destination", async () => {
  const sample = cases.find(sample => sample.name === "docx-forward")!;
  const output = await convert(encode(sample.rtf), "docx", "command");
  const parts = readZipArchiveEntries(output);
  // Supply the independently owned bookmark property after RTF import. This
  // checks that the retained link can resolve without conflating both imports.
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace("<w:body>",
    '<w:body><w:p><w:bookmarkStart w:id="0" w:name="Target"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>')));
  const files = new Map([["/linked.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/linked.docx"], files)).exitCode, 0);
  assert.deepEqual(inspect(files.get("/linked.odt")!, "odt"), {paragraphs: ["Destination", ...sample.paragraphs], links: sample.links});
  for (const extension of ["docx", "odt"]) {
    assert.equal((await runSofficeCli(["--convert-to", "pdf", `/linked.${extension}`], files)).exitCode, 0);
    const pdf = await PDFDocument.load(files.get("/linked.pdf")!);
    const annotations = pdf.getPage(0).node.Annots()!;
    assert.equal(annotations.size(), 1);
    const action = annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict);
    assert.equal(action.get(PDFName.of("S")), PDFName.of("GoTo"));
    assert.equal(action.lookup(PDFName.of("D"), PDFArray).get(0).toString(), pdf.getPage(0).ref.toString());
  }
});

for (const route of ["sync", "command"] as const)
it(`does not turn an unresolved local link into an external PDF action (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 {\field{\*\fldinst HYPERLINK \\l "Missing"}{\fldrslt Local}} {\field{\*\fldinst HYPERLINK "https://example.com/reference"}{\fldrslt External}}}`);
  const pdf = await PDFDocument.load(await convert(input, "pdf", route));
  const annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(annotations.size(), 1);
  assert.equal(annotations.lookup(0, PDFDict).lookup(PDFName.of("A"), PDFDict).get(PDFName.of("S")), PDFName.of("URI"));
});

for (const mode of ["cancel", "output-limit"] as const)
it(`keeps local-link output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel local link");
  const input = encode(cases.find(sample => sample.name === "docx-forward")!.rtf), saved = encode("previous document");
  const scratch = new Set<unknown>(), create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<w:hyperlink w:anchor="')) {serialized = true; if (mode === "cancel") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    if (mode === "cancel") assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
