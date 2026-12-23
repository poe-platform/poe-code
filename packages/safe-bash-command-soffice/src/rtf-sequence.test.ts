import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-sequence.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
type Route = "sync" | "async" | "file" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, to: string, route: Route, from = "rtf") {
  const original = input.slice(), files = new Map([[`/input.${from}`, input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${from}`, input);
    const args = ["--headless", "--convert-to", to, `/input.${from}`];
    const result = route === "sync" && to !== "odt" && from === "rtf" ? runSofficeCliSync(args, files) : route === "async" || route === "sync" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, `/input.${from}`), original);
    return route === "sync" || route === "async" ? files.get(`/input.${to}`)! : await readFuseFile(fs, `/input.${to}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function text(node: XmlElement): string {return node.name === "text:s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");}
function inspect(bytes: Uint8Array, format: string) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")!), {retainContent: true}))];
  const fields = nodes.filter(n => n.localName === (format === "docx" ? "instrText" : "sequence"));
  return {
    names: fields.map(n => format === "docx" ? n.text.trim().split(" ")[1] : attr(n, "name")),
    paragraphs: nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => format === "docx" ? [...elements(n)].filter(n => n.name === "w:t").map(n => n.text).join("") : text(n)),
    nodes, fields
  };
}
function pdfText(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs.map(g => g.unicode).join(""));
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Explicit ARABIC and next
// preserve named counters; editable/TXT caches remain authored. Bare and quoted
// names have oracle limitations and are not used to establish named identity.
for (const route of ["sync", "file"] as const) for (const sample of references.filter(sample => route !== "sync" || sample.format === "docx"))
it(`retains recorded RTF named counters: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const output = await convert(input, sample.format, route), actual = inspect(output, sample.format);
  assert.deepEqual(actual.names, sample.names);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  if (sample.format === "odt") for (const field of actual.fields) {
    assert.equal(attr(field, "formula"), `ooow:${attr(field, "name")}+1`);
    assert.equal(attr(field, "num-format"), "1");
    assert.ok(actual.nodes.some(n => n.localName === "sequence-decl" && attr(n, "name") === attr(field, "name")));
  }
  const expected = sample.pdf.map(page => page.split("\n").join(""));
  assert.deepEqual(pdfText(await convert(input, "pdf", route)), expected);
  if (sample.format === "docx") assert.deepEqual(pdfText(await convert(output, "pdf", route, sample.format)), expected);
  const other = sample.format === "docx" ? "odt" : "docx";
  const reread = await convert(output, other, route, sample.format);
  assert.deepEqual(inspect(reread, other).names, sample.names);
  if (other === "docx") assert.deepEqual(pdfText(await convert(reread, "pdf", route, "docx")), expected);
  const txt = decode(await convert(input, "txt", route));
  assert.deepEqual(txt.split("\n").map(line => line.trim()).filter(Boolean), sample.paragraphs);
});
for (const route of ["async", "command"] as const) it(`exposes named RTF counters through ${route}`, async () => {
  const sample = references[2]!;
  assert.deepEqual(inspect(await convert(encode(sample.rtf), "docx", route), "docx").names, sample.names);
});

const field = (name: string, cache: string, suffix = String.raw`\\* ARABIC`) => String.raw`{\field{\*\fldinst SEQ ${name} ${suffix}}{\fldrslt ${cache}}}`;
for (const route of ["sync", "file"] as const) it(`retains empty, adjacent and styled sequence caches (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\dntblnsbdb ${field("Figure", "")}${field("Figure", String.raw`A{\b B}{\i C}`)}${field("Table", " ")}\par ${field("Figure", "")}\par END}`);
  for (const format of ["docx", "odt"]) {
    const output = await convert(input, format, route), actual = inspect(output, format);
    assert.deepEqual(actual.names, ["Figure", "Figure", "Table", "Figure"]);
    assert.deepEqual(actual.paragraphs, ["ABC ", "", "END"]);
    if (format === "docx") {
      assert.ok(actual.nodes.some(n => n.name === "w:b"));
      assert.ok(actual.nodes.some(n => n.name === "w:i"));
    }
  }
  assert.deepEqual(pdfText(await convert(input, "pdf", route)), ["1213END"]);
});
for (const route of ["sync", "file"] as const) it(`leaves unsupported sequence instructions opaque (${route})`, async () => {
  const input = encode(String.raw`{\rtf1 ${field("Figure", "77", String.raw`\\r 7.5`)} ${field("Figure", "88", String.raw`\\c 7`)} ${field("Figure", "IX", String.raw`\\* ROMAN`)} ${field('"Figure"', "66")} ${field("x".repeat(257), "55")} ${field("Figure", "99")}}`);
  const output = await convert(input, "docx", route);
  assert.deepEqual(inspect(output, "docx").names, ["Figure"]);
  assert.deepEqual(inspect(output, "docx").paragraphs, ["77 88 IX 66 55 99"]);
  assert.deepEqual(pdfText(await convert(input, "pdf", route)), ["77 88 IX 66 55 1"]);
});

it("retains a sequence cache across storage pages and resets counters for each input", async () => {
  const cache = "a".repeat(16383) + "🚀<&", input = encode(String.raw`{\rtf1 ${field("Figure", "a".repeat(16383) + String.raw`\u-10179?\u-8576?<&`)}${field("Figure", "77")}}`);
  const output = await convert(input, "docx", "file");
  assert.deepEqual(inspect(output, "docx").names, ["Figure", "Figure"]);
  assert.deepEqual(inspect(output, "docx").paragraphs, [cache + "77"]);
  const fs = createMemoryFuseFileSystem();
  try {
    for (const name of ["first", "second"]) await writeFuseFile(fs, `/${name}.rtf`, input);
    assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/first.rtf", "/second.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
    for (const name of ["first", "second"]) assert.deepEqual(pdfText(await readFuseFile(fs, `/${name}.pdf`)), ["12"]);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "storage failure", "output limit"] as const)
it(`keeps sequence output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = encode(references[2]!.rtf), saved = encode("previous document");
  const output = await convert(input, "docx", "file");
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:instrText") && decode(bytes).includes(" SEQ Figure ")) {
      reached = true;
      if (mode === "cancel") controller.abort(failure);
      if (mode === "storage failure") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: output.length - 1}} : {}),
      stdout: sinks.stdout, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else if (mode === "output limit") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else await assert.rejects(pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
