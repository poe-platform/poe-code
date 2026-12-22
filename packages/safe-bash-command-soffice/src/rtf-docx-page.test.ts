import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-page.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  return {
    fields: nodes.filter(node => node.localName === "fldSimple").map(node => ({
      instruction: node.attributes.find(attribute => attribute.localName === "instr")!.value.trim(),
      cache: [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("")
    })),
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

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports and rereads,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Complex PAGE instructions
// and the diagnostic's equivalent fldSimple both remain editable. The edited
// reference updates to 2; only field semantics, not whole-document pixels, are asserted.
for (const route of ["sync", "command"] as const) for (const sample of cases)
it(`retains recorded editable DOCX PAGE fields: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, route), actual = inspect(output);
  assert.deepEqual(actual.fields.map(field => field.instruction), sample.fields);
  assert.deepEqual(actual.fields.map(field => field.cache), sample.fields.map(() => "1"));
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  if (!sample.editedPages) return;
  const parts = readZipArchiveEntries(output);
  const xml = decode(parts.get("word/document.xml"));
  parts.set("word/document.xml", encode(xml.replace("<w:body>", '<w:body><w:p><w:r><w:t>INSERTED.</w:t><w:br w:type="page"/></w:r></w:p>')));
  const files = new Map([["/edited.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/edited.docx"], files).exitCode, 0);
  const pdf = PdfDocument.load(files.get("/edited.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), sample.editedPages[1]!.join(""));
});

for (const route of ["async", "file"] as const) it(`exposes editable PAGE fields through the ${route} API`, async () => {
  assert.deepEqual(inspect(await convert(encode(cases[1]!.rtf), route)).fields, [{instruction: "PAGE", cache: "1"}]);
});

for (const route of ["sync", "command"] as const) it(`keeps adjacent fields, empty caches and formatting resets separate (${route})`, async () => {
  const output = await convert(encode(String.raw`{\rtf1 Before {\field{\*\fldinst page \\* MERGEFORMAT}{\fldrslt {\b 9}9}}{\field{\*\fldinst PAGE}{\fldrslt }}99\par RESET.}`), route);
  assert.deepEqual(inspect(output), {fields: [{instruction: "PAGE", cache: "1"}, {instruction: "PAGE", cache: "1"}], paragraphs: ["Before 1199", "RESET."]});
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
  const fields = nodes.filter(node => node.localName === "fldSimple");
  assert.equal([...elements(fields[0]!)].some(node => node.localName === "b"), true);
  assert.equal([...elements(fields[1]!)].some(node => node.localName === "b"), false);
});

for (const route of ["sync", "command"] as const) it(`leaves other fields, unsupported formats and oversized instructions opaque (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 {\field{\*\fldinst NUMWORDS}{\fldrslt 99}} {\field{\*\fldinst PAGE \\* roman}{\fldrslt ix}} {\field{\*\fldinst PAGE ${"x".repeat(256)}}{\fldrslt 77}} {\field{\*\fldinst PAGEREF bookmark}{\fldrslt 88}}}`);
  assert.deepEqual(inspect(await convert(input, route)), {fields: [], paragraphs: ["99 ix 77 88"]});
});

for (const route of ["sync", "command"] as const) it(`preserves PAGE boundaries at paragraph ends and after a table (${route})`, async () => {
  const field = String.raw`{\field{\*\fldinst PAGE}{\fldrslt 99}}`;
  const input = encode(String.raw`{\rtf1 ${field}\par\trowd\cellx3000 ${field}\cell\row\pard After ${field}}`);
  const actual = inspect(await convert(input, route));
  assert.deepEqual(actual.fields, [{instruction: "PAGE", cache: "1"}, {instruction: "PAGE", cache: "1"}]);
  assert.deepEqual(actual.paragraphs, ["1", "99", "After 1"]);
});

it("keeps cached RTF text in the other target formats", async () => {
  for (const target of ["txt", "html", "odt"]) {
    const files = new Map([["/input.rtf", encode(cases[1]!.rtf)]]);
    const result = await runSofficeCli(["--convert-to", target, "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get(`/input.${target}`)!;
    const text = target === "odt" ? [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))]
      .filter(node => node.localName === "p").map(node => [...elements(node)].map(child => child.text).join("")).join("") : decode(output);
    assert.ok(text.includes("99"), target);
  }
});

it("cancels PAGE serialization without publishing output or retaining scratch storage", async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel PAGE");
  const input = encode(cases[1]!.rtf), saved = encode("previous document"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write;
  let serialized = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:fldSimple")) {serialized = true; controller.abort(failure);}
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
