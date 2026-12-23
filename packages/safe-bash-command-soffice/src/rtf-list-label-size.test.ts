import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-label-size.json" with {type: "json"};
import hierarchy from "./fixtures/rtf-decimal-hierarchy.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const body = ["First item.", "Second item.", "AFTER."];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, source: string, target: string, route: "file" | "sync" | "async" | "command" = "file") {
  const original = input.slice(), files = new Map([[`/input.${source}`, input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "--outdir", "/output", `/input.${source}`];
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}

function editableSize(output: Uint8Array, format: string, expected: number | undefined, bodySize: number) {
  const parts = readZipArchiveEntries(output), docx = format === "docx";
  const root = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)], paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(text).filter(Boolean), body);
  if (docx) {
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    const size = numbering.find(n => n.name === "w:sz");
    assert.equal(size && Number(attr(size, "w:val")) / 2, expected);
    for (const run of nodes.filter(n => n.name === "w:r")) {
      const size = [...elements(run)].find(n => n.name === "w:sz");
      if (size) assert.equal(Number(attr(size, "w:val")) / 2, bodySize);
    }
    assert.equal([...elements(paragraphs.at(-1)!)].some(n => n.name === "w:numPr"), false);
  } else {
    const list = nodes.find(n => n.name === "text:list")!;
    const style = nodes.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
    const level = style.children[0]!;
    const labelStyle = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(level, "text:style-name"));
    const properties = level.children.find(n => n.name === "style:text-properties") ?? labelStyle?.children.find(n => n.name === "style:text-properties");
    assert.equal(properties && attr(properties, "fo:font-size"), expected === undefined ? undefined : `${expected}pt`);
    const flow = nodes.find(n => n.name === "office:text")!;
    assert.ok(flow.children.some(n => n.name === "text:p" && text(n) === "AFTER."));
  }
}

function inspectPdf(output: Uint8Array, sample: typeof cases[number], direct = true) {
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const rows = new Map<number, typeof glyphs>();
  for (const glyph of glyphs) {const row = rows.get(glyph.baselineY) ?? []; row.push(glyph); rows.set(glyph.baselineY, row);}
  assert.equal(rows.size, sample.origins.length);
  for (const [i, row] of [...rows.values()].entries()) {
    const expected = sample.origins[i]!;
    assert.equal(row.map(g => g.unicode).join(""), expected.text.split(" ").join(""));
    if (direct) assert.ok(Math.abs(792 - row[0]!.baselineY - expected.y) < 0.06, `${sample.target}/${sample.variant} row ${i}: ${792 - row[0]!.baselineY} != ${expected.y}`);
    for (const [j, glyph] of row.entries()) assert.equal(glyph.fontSize, i < 2 && j < 2 ? sample.labelSize : sample.bodySize);
  }
}

// Exact source inputs, label properties and baselines recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Baselines and font sizes are the scope here; default tab-stop ownership is separate.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`retains recorded list-label size and line metrics: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  inspectPdf(await convert(encode(sample.rtf), "rtf", "pdf", route), sample);
  if (sample.target !== "pdf" && (route === "file" || sample.target === "docx")) {
    const output = await convert(encode(sample.rtf), "rtf", sample.target, route);
    editableSize(output, sample.target, sample.variant === "size" ? sample.labelSize : undefined, sample.bodySize);
    if (sample.target === "docx") inspectPdf(await convert(output, "docx", "pdf"), sample, false);
    else {
      editableSize(await convert(output, "odt", "docx"), "docx", sample.variant === "size" ? sample.labelSize : undefined, sample.bodySize);
      if (sample.variant === "size") inspectPdf(await convert(output, "odt", "pdf"), sample, false);
    }
  }
});

it("cleans up bounded label-size storage atomically on cancellation", async t => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "size")!;
  const input = encode(sample.rtf), previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), cancelled = new Error("cancelled"), handles = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('<w:sz w:val="48"')) controller.abort(cancelled);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks}), error => error === cancelled);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const)
it(`preserves label size through ${route}`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "size")!;
  editableSize(await convert(encode(sample.rtf), "rtf", "docx", route), "docx", 24, 11);
});

it("retains odd half-point label sizes without changing body runs", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "size")!;
  const defaultSample = cases.find(c => c.target === "docx" && c.variant === "default")!;
  const output = await convert(encode(sample.rtf.replace("\\fs48", "\\fs37")), "rtf", "docx");
  editableSize(output, "docx", 18.5, 11);
  const control = await convert(encode(defaultSample.rtf), "rtf", "docx");
  assert.deepEqual(readZipArchiveEntries(output).get("word/document.xml"), readZipArchiveEntries(control).get("word/document.xml"));
});

it("keeps explicit sizes scoped to their list levels", async () => {
  const sample = hierarchy.find(c => c.target === "docx" && c.variant === "decimal")!;
  const input = sample.rtf.replace("\\listlevel", "\\listlevel\\fs37");
  const output = await convert(encode(input), "rtf", "docx");
  const levels = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/numbering.xml"))))].filter(n => n.name === "w:lvl");
  assert.deepEqual(levels.map(level => {
    const size = [...elements(level)].find(n => n.name === "w:sz");
    return size && Number(attr(size, "w:val")) / 2;
  }), [18.5, undefined]);
  const control = await convert(encode(sample.rtf), "rtf", "docx");
  assert.deepEqual(readZipArchiveEntries(output).get("word/document.xml"), readZipArchiveEntries(control).get("word/document.xml"));
});

it("ignores invalid and nested destination sizes as body size parsing does", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "size")!;
  const input = sample.rtf.replace("\\fs48", "\\fs0\\fs-1{\\*\\unknown\\fs60}");
  editableSize(await convert(encode(input), "rtf", "docx"), "docx", undefined, 11);
});
