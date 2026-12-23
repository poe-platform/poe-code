import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-font.json" with {type: "json"};
import legacyCases from "./fixtures/rtf-legacy-font.json" with {type: "json"};

// Exact RTF inputs and label families recorded with LibreOffice WASM 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Body runs are identical
// between default/font controls; only the active list label selects Courier New.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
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
function labelFont(output: Uint8Array, format: string): string | undefined {
  const parts = readZipArchiveEntries(output);
  if (format === "docx") {
    const nodes = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    const font = nodes.find(n => n.name === "w:rFonts");
    return font && attr(font, "w:ascii");
  }
  const nodes = ["content.xml", "styles.xml"].flatMap(name => parts.has(name) ? [...elements(parseXml(decode(parts.get(name))))] : []);
  const list = nodes.find(n => n.name === "text:list")!;
  const definition = nodes.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
  const level = definition.children[0]!;
  const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(level, "text:style-name"));
  const properties = [...elements(style ?? level)].find(n => n.name === "style:text-properties");
  return properties && (attr(properties, "fo:font-family") ?? attr(properties, "style:font-name"));
}
function pdfFonts(output: Uint8Array, label: string, body: string) {
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), "1.Firstitem.2.Seconditem.AFTER.");
  const family = (name: string) => name === "Courier New" ? "LiberationMono" : name === "Calibri" ? "Carlito-Regular" : name === "Arial" ? "LiberationSans" : "LiberationSerif";
  for (const [index, glyph] of glyphs.entries()) assert.equal(glyph.fontName === "Times-Roman" ? "LiberationSerif" : glyph.fontName, family(index < 2 || index === 12 || index === 13 ? label : body), `glyph ${index}: ${glyph.unicode}`);
}
for (const [kind, samples] of [["modern", cases], ["legacy", legacyCases]] as const) {
for (const sample of samples) for (const route of sample.target === "odt" ? ["file"] as const : ["file", "sync"] as const)
it(`retains recorded ${kind} list font: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(encode(sample.rtf), "rtf", sample.target, route);
  if (sample.target === "pdf") pdfFonts(output, sample.labelFont, sample.bodyFont);
  else {
    assert.equal(labelFont(output, sample.target), sample.labelFont);
    pdfFonts(await convert(output, sample.target, "pdf"), sample.labelFont, sample.bodyFont);
    const other = sample.target === "docx" ? "odt" : "docx";
    assert.equal(labelFont(await convert(output, sample.target, other), other), sample.labelFont);
    const control = samples.find(c => c.target === sample.target && c.variant === "default")!;
    if (sample.target === "docx") {
      const parts = readZipArchiveEntries(output), baseline = readZipArchiveEntries(await convert(encode(control.rtf), "rtf", "docx", route));
      assert.deepEqual(parts.get("word/document.xml"), baseline.get("word/document.xml"), "label selection leaves all body runs and reset paragraph unchanged");
      if (sample.variant !== "font") assert.deepEqual(parts.get("word/numbering.xml"), baseline.get("word/numbering.xml"), "ignored legacy properties leave all label formatting unchanged");
    }
  }
});
for (const route of ["async", "command"] as const) it(`resolves another ${kind} list font through ${route}`, async () => {
  const sample = samples.find(c => c.target === "pdf" && c.variant === "font")!;
  const input = sample.rtf.replace("Courier New", "Arial");
  pdfFonts(await convert(encode(input), "rtf", "pdf", route), "Arial", sample.bodyFont);
});

for (const route of ["file", "sync"] as const) it(`retains escaped ${kind} font names and ignores absent label selection (${route})`, async () => {
  const sample = samples.find(c => c.target === "docx" && c.variant === "font")!;
  assert.equal(labelFont(await convert(encode(sample.rtf.replace("Courier New", "Custom & Font")), "rtf", "docx", route), "docx"), "Custom & Font");
  const absent = kind === "legacy" ? sample.rtf.replaceAll(String.raw`\pnf1`, "") : sample.rtf.replace(String.raw`\f0\f1\fi-360`, String.raw`\fi-360`);
  assert.equal(labelFont(await convert(encode(absent), "rtf", "docx", route), "docx"), undefined);
});

it(`keeps ${kind} list font storage bounded and output atomic when cancelled`, async t => {
  const input = encode(samples.find(c => c.target === "docx" && c.variant === "font")!.rtf);
  const previous = encode("previous document"), fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled");
  const handles = new Set<unknown>(), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('"sourceFontFamily":"Courier New"')) controller.abort(cancelled);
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
}
