import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-alignment.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), retained ? [`input.${target}`, "input.rtf"].sort() : ["input.rtf"]);
    return retained ? await readFuseFile(fs, `/input.${target}`) : files.get(`/input.${target}`)!;
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function checkEditable(output: Uint8Array, target: string, alignment: string) {
  const parts = readZipArchiveEntries(output), docx = target === "docx";
  const nodes = [...elements(parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  function text(node: XmlElement): string {if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1)); return node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" || c.kind === "cdata" ? c.text : "").join("");}
  assert.deepEqual(paragraphs.map(text), ["First item.", "Second item.", "AFTER."]);
  if (docx) {
    const levels = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    assert.deepEqual(levels.filter(n => n.name === "w:lvlJc").map(n => attr(n, "w:val")), [alignment]);
    assert.equal(nodes.filter(n => n.name === "w:numPr").length, 2);
    assert.ok(![...elements(paragraphs.at(-1)!)].some(n => n.name === "w:numPr"));
    assert.ok(nodes.filter(n => n.name === "w:jc").every(n => attr(n, "w:val") === "left"));
  } else {
    const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const list = nodes.find(n => n.name === "text:list")!;
    const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
    const properties = [...elements(style)].find(n => n.name === "style:list-level-properties")!;
    const actual = attr(properties, "fo:text-align") ?? "left";
    assert.equal(actual === "end" ? "right" : actual, alignment);
    assert.equal(nodes.filter(n => n.name === "text:list-item").length, 2);
    assert.equal(nodes.find(n => n.name === "office:text")!.children.at(-1)!.name, "text:p");
  }
}
function checkPdf(output: Uint8Array, sample: typeof cases[number]) {
  const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  const expected = sample.glyphs.filter(g => g.c.trim());
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.x) < 0.02, `${glyph.unicode} x: ${glyph.matrix[4]} vs ${expected[index]!.x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - expected[index]!.y) < 0.02, `${glyph.unicode} y`);
  }
}
// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Exact inputs, native label alignment and glyph positions; no live reference tool.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`preserves label alignment without moving body text: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") checkPdf(output, sample); else checkEditable(output, sample.target, sample.alignment);
});
for (const variant of ["center", "right"]) for (const route of ["async", "command"] as const) it(`preserves ${variant} labels through ${route}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === variant)!;
  checkPdf(await convert(sample.rtf, "pdf", route), sample);
});
for (const variant of ["center", "right"]) for (const target of ["docx", "odt"]) it(`retains ${variant} labels on ${target} reread`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === variant)!;
  const output = await convert(sample.rtf, target, "file"), files = new Map([[`/input.${target}`, output]]);
  const other = target === "docx" ? "odt" : "docx";
  const result = await runSofficeCli(["--convert-to", other, `/input.${target}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  checkEditable(files.get(`/input.${other}`)!, other, variant);
});

for (const alignment of ["center", "right"]) for (const target of ["docx", "odt"]) it(`keeps ${alignment} labels and body tabs through ${target} PDF rereads`, async () => {
  const results = [];
  for (const variant of [alignment, "tab"]) {
    const sample = cases.find(c => c.target === target && c.variant === variant)!;
    const output = await convert(sample.rtf, target, "file"), files = new Map([[`/input.${target}`, output]]);
    const result = await runSofficeCli(["--convert-to", "pdf", `/input.${target}`], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "9.Firstitem.10.Seconditem.AFTER.");
    results.push(glyphs);
  }
  const [aligned, left] = results;
  const reference = cases.find(c => c.target === target && c.variant === alignment)!.glyphs.filter(g => g.c.trim());
  const control = cases.find(c => c.target === target && c.variant === "tab")!.glyphs.filter(g => g.c.trim());
  for (const [index, glyph] of aligned!.entries()) {
    const shift = left![index]!.matrix[4] - glyph.matrix[4];
    const expected = control[index]!.x - reference[index]!.x;
    // Compare alignment shifts in ems; unrelated editable font defaults retain their own metrics.
    assert.ok(Math.abs(shift / glyph.fontSize - expected / (target === "docx" ? 11 : 12)) < 0.004, `${target}/${glyph.unicode}: shift ${shift} vs ${expected}`);
    assert.equal(glyph.baselineY, left![index]!.baselineY);
  }
});

for (const control of ["", String.raw`\leveljc0`, String.raw`\leveljc1\leveljc0`, String.raw`\leveljc2\leveljc0`])
it(`defaults and resets label alignment to left: ${control}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "tab")!;
  checkPdf(await convert(sample.rtf.replace(String.raw`\leveljc0`, control), "pdf", "sync"), sample);
});

it("keeps alignment and separators local to bounded list-level records", async () => {
  const rtf = String.raw`{\rtf1{\*\listtable{\list{\listlevel\levelnfc0\leveljc1\levelfollow1}{\listlevel\levelnfc0\levelfollow2}{\listlevel\levelnfc0\leveljc2}\listid1}}{\*\listoverridetable{\listoverride\listid1\ls1}}\pard\ls1\ilvl0 First\par\pard\ls1\ilvl1 Second\par\pard\ls1\ilvl2 Third\par\pard AFTER\par}`;
  const output = await convert(rtf, "docx", "file");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/numbering.xml"))))];
  assert.deepEqual(nodes.filter(n => n.name === "w:lvlJc").map(n => attr(n, "w:val")), ["center", "left", "right"]);
  assert.deepEqual(nodes.filter(n => n.name === "w:suff").map(n => attr(n, "w:val")), ["space", "nothing", "tab"]);
});

for (const alignment of ["center", "right"]) for (const failure of ["cancel", "output limit"] as const) it(`keeps ${alignment} list writes bounded and atomic on ${failure}`, async t => {
  const input = encode(cases.find(c => c.target === "docx" && c.variant === alignment)!.rtf);
  const previous = encode("saved DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(`cancel ${alignment} list`);
  const handles = new Set<unknown>(), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  let cancelled = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (failure === "cancel" && decode(bytes).includes(`<w:lvlJc w:val="${alignment}"/>`)) {cancelled = true; controller.abort(reason);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "docx", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: sinks.stdout, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.ok(cancelled);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
