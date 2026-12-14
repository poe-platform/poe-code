import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {DocxNumbering} from "./retained-docx-numbering.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function document(starts: readonly number[], levels: readonly number[], override = "", formats: readonly string[] = []) {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${w}><w:body>${levels.map((level, index) => `<w:p><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="${level}"/></w:numPr></w:pPr><w:r><w:t>Item ${index + 1}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering ${w}><w:abstractNum w:abstractNumId="1">${starts.map((start, level) => `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${formats[level] ?? "decimal"}"/><w:lvlText w:val="${starts.slice(0, level + 1).map((_, index) => `%${index + 1}`).join(".")}."/><w:suff w:val="space"/></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override}</w:num></w:numbering>`)
  });
}
const cases = [
  // Recorded skipped mixed-format labels from LibreOffice WASM 2.7.2.
  {name: "skipped mixed formats", starts: [1, 7, 3], formats: ["decimal", "lowerLetter", "lowerRoman"], odtFormats: ["1", "a", "i"], levels: [0, 2, 2, 0], labels: ["1", "1.g.iii", "1.g.iv", "2"], odtStarts: ["1", "3", undefined, undefined]},
  {name: "skipped same formats", starts: [1, 7, 3], formats: ["lowerLetter", "lowerLetter", "lowerLetter"], odtFormats: ["a", "a", "a"], levels: [0, 2, 2, 0], labels: ["a", "a.g.c", "a.g.d", "b"], odtStarts: ["1", "3", undefined, undefined]},
  {name: "begin deep mixed formats", starts: [2, 27, 3], formats: ["upperRoman", "upperLetter", "lowerRoman"], odtFormats: ["I", "A", "i"], levels: [2, 2, 0], labels: ["II.AA.iii", "II.AA.iv", "III"], odtStarts: ["3", undefined, undefined]},
  {name: "skipped format override", starts: [1, 7, 3], formats: ["decimal", "lowerLetter", "lowerRoman"], odtFormats: ["1", "I", "i"], levels: [0, 2, 2, 0], override: '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="9"/><w:lvl w:ilvl="1"><w:start w:val="8"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1.%2."/></w:lvl></w:lvlOverride>', labels: ["1", "1.IX.iii", "1.IX.iv", "2"], odtStarts: ["1", "3", undefined, undefined]},
  // These three decimal label sequences were also recorded with LibreOffice WASM 2.7.2.
  {name: "begin deep", starts: [2, 3, 5], levels: [2, 2, 0], labels: ["2.3.5", "2.3.6", "3"], odtStarts: ["5", undefined, undefined]},
  {name: "later middle", starts: [1, 7, 3], levels: [0, 2, 1, 2, 0], labels: ["1", "1.7.3", "1.8", "1.8.3", "2"], odtStarts: ["1", "3", undefined, "3", undefined]},
  {name: "five levels", starts: [2, 3, 5, 7, 11], levels: [0, 4, 4, 0], labels: ["2", "2.3.5.7.11", "2.3.5.7.12", "3"], odtStarts: ["2", "11", undefined, undefined]},
  {name: "ordinary starts and descendant reset", starts: [2, 3, 5], levels: [0, 1, 2, 0, 1, 2], labels: ["2", "2.3", "2.3.5", "3", "3.3", "3.3.5"], odtStarts: ["2", "3", "5", undefined, "3", "5"]},
  {name: "explicit ancestor restart", starts: [2, 3, 5], levels: [2, 0, 0], override: '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="9"/></w:lvlOverride>', labels: ["9.3.5", "9", "10"], odtStarts: ["5", "9", undefined]},
  {name: "ancestor level override", starts: [1, 7, 3], levels: [0, 2, 1, 2, 0], override: '<w:lvlOverride w:ilvl="1"><w:lvl w:ilvl="1"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/><w:suff w:val="space"/></w:lvl></w:lvlOverride>', labels: ["1", "1.9.3", "1.10", "1.10.3", "2"], odtStarts: ["1", "3", undefined, "3", undefined]}
];
function verifyOdt(bytes: Uint8Array, sample: typeof cases[number]) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true}))];
  const items = nodes.filter(node => node.localName === "list-item");
  const definitions = nodes.filter(node => node.localName === "list-level-style-number");
  assert.equal(definitions.length, sample.starts.length);
  for (const [level, definition] of definitions.entries()) {
    const format = sample.odtFormats?.[level] ?? "1";
    assert.equal(attr(definition, "num-format"), format, `level ${level + 1} keeps its authored format`);
    assert.equal(attr(definition, "num-letter-sync"), format === "a" || format === "A" ? "true" : undefined);
  }
  for (const level of new Set(sample.levels)) {
    const definition = definitions.find(node => attr(node, "level") === String(level + 1))!;
    assert.equal(attr(definition, "num-list-format"), sample.starts.slice(0, level + 1).map((_, index) => `%${index + 1}%`).join(".") + ".", "a later explicit ancestor uses its own label template");
  }
  assert.deepEqual(items.map(item => attr(item, "start-value")), sample.odtStarts);
  const text = (node: XmlElement): string => node.localName === "s" ? " " : node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), sample.levels.map((_, index) => `Item ${index + 1}`), "editable list labels, without fake ancestor paragraphs");
  assert.ok(nodes.filter(node => node.localName === "list-header").every(node => node.children.every(child => child.localName === "list")));
}
for (const route of ["async PDF", "sync PDF", "ODT"] as const) for (const sample of cases) it(`advances implicit ancestors: ${sample.name} (${route})`, async () => {
  const input = document(sample.starts, sample.levels, sample.override, sample.formats), original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--convert-to", route === "ODT" ? "odt" : "pdf", "/source.docx"];
  const result = route === "sync PDF" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  if (route === "ODT") verifyOdt(files.get("/source.odt")!, sample);
  else assert.equal(PdfDocument.load(files.get("/source.pdf")!).extractText().trim(), sample.labels.map((label, index) => `${label}. Item ${index + 1}`).join("\n"));
});

for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage"] as const) it(`keeps implicit counters bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases[0]!, input = document(sample.starts, sample.levels, sample.override, sample.formats), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let visited = 0, diagnostic = "", opened = 0;
  const next = DocxNumbering.prototype.next;
  t.mock.method(DocxNumbering.prototype, "next", async function(this: DocxNumbering, ...args: Parameters<typeof next>) {
    visited++;
    const result = await next.apply(this, args);
    if (visited === 3 && mode === "cancel") controller.abort(failure);
    return result;
  });
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (visited === 3 && mode === "storage") throw failure;
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"], limits = mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {};
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io});
    if (mode === "cancel" || mode === "input limit" || mode === "output limit") await assert.rejects(async () => await pending, error => mode === "cancel" ? error === failure : error instanceof RangeError);
    else assert.equal((await pending).exitCode, mode === "storage" ? 1 : 0, diagnostic);
    if (mode === "file" || mode === "command") verifyOdt(await readFuseFile(backing, "/source.odt"), sample);
    else assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    if (mode !== "input limit") {assert.ok(visited >= 3); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

it("retains skipped ancestor formats in table cells", async () => {
  const sample = cases[0]!;
  const parts = Object.fromEntries(readZipArchiveEntries(document(sample.starts, sample.levels, sample.override, sample.formats)));
  parts["word/document.xml"] = encode(decode(parts["word/document.xml"]).replace("<w:body>", '<w:body><w:tbl><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc>').replace("</w:body>", "</w:tc></w:tr></w:tbl></w:body>"));
  const input = createStoredZipArchive(parts), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verifyOdt(files.get("/source.odt")!, sample);
  assert.deepEqual(input, original);
});
