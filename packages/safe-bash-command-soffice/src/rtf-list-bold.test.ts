import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-bold.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;

// Recorded with LibreOffice WASM @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: numbering rPr/b and
// the active ODT label style are bold; body runs equal the default control.
for (const sample of cases) for (const route of sample.target === "odt" ? ["file"] as const : ["sync", "file"] as const)
it(`retains RTF list-label bold without changing body formatting (${sample.target}/${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  const control = await convert(sample.rtf.replace(String.raw`\f0\b\fi`, String.raw`\f0\fi`), sample.target, route);
  if (sample.target === "pdf") {
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const plain = PdfDocument.load(control).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines.length, 3);
    for (const [index, line] of lines.entries()) {
      const body = index < 2 ? line.slice(2) : line;
      if (index < 2) assert.ok(line.slice(0, 2).every(g => g.fontName === "LiberationSerif-Bold"), JSON.stringify(line.slice(0, 2).map(g => g.fontName)));
      assert.ok(body.every(g => g.fontName === "LiberationSerif"));
      assert.deepEqual(body.map(g => [g.unicode, g.fontSize, g.matrix, g.baselineY]), plain.filter(g => g.baselineY === line[0]!.baselineY).slice(index < 2 ? 2 : 0).map(g => [g.unicode, g.fontSize, g.matrix, g.baselineY]));
    }
    const origins = glyphs.filter(g => ["1", "2", "F", "S", "A"].includes(g.unicode));
    assert.equal(origins.length, sample.origins!.length);
    for (const [index, actual] of origins.entries()) {
      const expected = sample.origins![index]!;
      assert.equal(actual.unicode, expected.c);
      assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.02);
      assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.02);
    }
  } else {
    const parts = readZipArchiveEntries(output), baseline = readZipArchiveEntries(control);
    if (sample.target === "docx") {
      assert.deepEqual(parts.get("word/document.xml"), baseline.get("word/document.xml"));
      const numbering = parseXml(decode(parts.get("word/numbering.xml")));
      const level = [...elements(numbering)].find(n => n.name === "w:lvl")!;
      assert.ok(level.children.find(n => n.name === "w:rPr")?.children.some(n => n.name === "w:b"));
    } else {
      const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
      const plain = parseXml(decode(baseline.get("content.xml")), {retainContent: true});
      const all = [...elements(root)], body = all.find(n => n.name === "office:text")!;
      assert.deepEqual(body, [...elements(plain)].find(n => n.name === "office:text"));
      const list = body.children.find(n => n.name === "text:list")!;
      const style = all.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
      const level = style.children.find(n => n.name === "text:list-level-style-number")!;
      const named = [...all, ...elements(parseXml(decode(parts.get("styles.xml"))))].find(n => n.name === "style:style" && attr(n, "style:name") === attr(level, "text:style-name"));
      const properties = (named ?? level).children.find(n => n.name === "style:text-properties")!;
      assert.ok(properties, "the active list label has text properties");
      assert.equal(attr(properties, "fo:font-weight"), "bold");
    }
    const files = new Map([[`/input.${sample.target}`, output]]);
    const target = sample.target === "odt" ? "docx" : "pdf";
    const reread = await runSofficeCli(["--convert-to", target, `/input.${sample.target}`], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    if (sample.target === "odt") {
      assert.ok(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/numbering.xml")).includes("<w:b"));
      const rendered = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
      assert.equal(rendered.exitCode, 0, rendered.stderr);
      const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs[0]!.fontName, "LiberationSerif-Bold");
      assert.equal(glyphs.find(g => g.unicode === "F")!.fontName, "LiberationSerif");
    } else {
      const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs[0]!.fontName, "Carlito-Bold");
      assert.equal(glyphs.find(g => g.unicode === "F")!.fontName, "Carlito-Regular");
    }
  }
});

for (const route of ["async", "command"] as const) it(`routes bold list labels through ${route}`, async () => {
  const sample = cases.find(c => c.target === "pdf")!;
  const glyphs = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs[0]!.fontName, "LiberationSerif-Bold");
  assert.equal(glyphs.find(g => g.unicode === "F")!.fontName, "LiberationSerif");
});

for (const route of ["sync", "file"] as const) it(`keeps explicit list b0 and separate definitions scoped (${route})`, async () => {
  const source = String.raw`{\rtf1\dntblnsbdb{\*\listtable{\list{\listlevel\levelnfc0\b}\listid1}{\list{\listlevel\levelnfc0\b\b0}\listid2}}{\*\listoverridetable{\listoverride\listid1\ls1}{\listoverride\listid2\ls2}}\pard\ls1 First\par\pard\ls2\b Second\par\pard\b0 AFTER\par}`;
  const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines[0]![0]!.fontName, "LiberationSerif-Bold");
  assert.equal(lines[0]!.find(g => g.unicode === "F")!.fontName, "LiberationSerif");
  assert.equal(lines[1]![0]!.fontName, "LiberationSerif");
  assert.equal(lines[1]!.find(g => g.unicode === "S")!.fontName, "LiberationSerif-Bold");
  assert.ok(lines[2]!.every(g => g.fontName === "LiberationSerif"));
  if (route === "file") {
    const files = new Map([["/input.odt", await convert(source, "odt", route)]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const numbering = parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/numbering.xml")));
    const weights = [...elements(numbering)].filter(n => n.name === "w:b");
    assert.equal(weights.length, 2);
    assert.equal(attr(weights[1]!, "w:val"), "0");
  }
});

for (const route of ["sync", "file"] as const) it(`keeps label bold on its authored nesting level (${route})`, async () => {
  const source = String.raw`{\rtf1\dntblnsbdb{\*\listtable{\list{\listlevel\levelnfc0\b}{\listlevel\levelnfc0\b0}{\listlevel\levelnfc0}\listid1}}{\*\listoverridetable{\listoverride\listid1\ls1}}\pard\ls1 Parent\par\pard\ls1\ilvl1 Child\par\pard\ls1\ilvl2 Third\par\pard\ls1 Parent\par\pard AFTER\par}`;
  const glyphs = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(lines.map(line => line[0]!.fontName), ["LiberationSerif-Bold", "LiberationSerif", "LiberationSerif", "LiberationSerif-Bold", "LiberationSerif"]);
  assert.ok(lines.every(line => line.slice(2).every(g => g.fontName === "LiberationSerif")));
  const parts = readZipArchiveEntries(await convert(source, "docx", route));
  const levels = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))].filter(n => n.name === "w:lvl");
  const bold = levels.map(level => [...elements(level)].find(n => n.name === "w:b"));
  assert.ok(bold[0]);
  assert.equal(attr(bold[1]!, "w:val"), "0");
  assert.equal(bold[2], undefined);
});

for (const failure of ["cancel", "output-limit"] as const) it(`releases bounded bold-list storage and preserves existing output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = encode(cases.find(c => c.target === "docx")!.rtf), previous = encode("existing document"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const write = PagedStorage.prototype.write;
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:abstractNum ") && decode(bytes).includes("<w:b")) {serialized = true; if (failure === "cancel") controller.abort(reason);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks}), error => failure === "cancel" ? error === reason : error instanceof RangeError);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
