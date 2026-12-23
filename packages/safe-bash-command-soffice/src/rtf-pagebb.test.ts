import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-pagebb.json" with {type: "json"};
import {RetainedRtfText} from "./retained-rtf.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(source: string, route: "command" | "file" | "async" | "sync", format = "pdf") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"];
  if (route === "async" || route === "sync") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
const pages = (bytes: Uint8Array) => {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).extractText().split("\n").filter(Boolean));
};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

// Recorded WASM PDF pages and typed paragraph breaks from its editable ODT rereads.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`paginates recorded RTF PAGEBB ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(pages(await convert(sample.rtf, route)), sample.pages);
});

for (const format of ["docx", "odt"] as const)
for (const sample of recorded.cases.filter(sample => sample.name !== "explicit-page"))
it(`retains PAGEBB paragraph properties for ${sample.name} (${format})`, async () => {
  const output = await convert(sample.rtf, "command", format);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml"))))];
  const paragraphs = nodes.filter(node => node.name === (format === "docx" ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraph => {
    if (format === "docx") return [...elements(paragraph)].some(node => node.localName === "pageBreakBefore");
    const style = nodes.find(node => node.name === "style:style" && attr(node, "name") === attr(paragraph, "style-name"));
    return !!style && [...elements(style)].some(node => attr(node, "break-before") === "page");
  }), sample.breaks);
  // The exported fixture has alternate font names outside the DOCX PDF reader's admitted faces.
  // Its direct PDF, DOCX metadata and ODT reread are checked above and below.
  if (sample.name === "exported" && format === "docx") return;
  const files = new Map([[`/reopen.${format}`, output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/reopen.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(pages(files.get("/reopen.pdf")!), sample.pages);
});

for (const route of ["file", "sync"] as const)
it(`exposes PAGEBB through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "inherited")!;
  assert.deepEqual(pages(await convert(sample.rtf, route)), sample.pages);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(await convert(sample.rtf, route, "docx")).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.name === "w:p").map(node => [...elements(node)].some(child => child.localName === "pageBreakBefore")), sample.breaks);
});

for (const route of ["command", "async"] as const)
it(`scopes PAGEBB across groups, PLAIN, PARD and repeating stories (${route})`, async () => {
  const source = String.raw`{\rtf1{\header\pagebb Header\par}{\footer\pagebb Footer\par}\pagebb First\par{\pagebb\b Second\par\plain Third\par}Fourth\par{\*\unknown\pagebb}Fifth\par\pagebb\pard Sixth}`;
  const pdf = PdfDocument.load(await convert(source, route));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().split("\n").filter(Boolean)), [["Header", "First", "Footer"], ["Header", "Second", "Footer"], ["Header", "Third", "Fourth", "Fifth", "Sixth", "Footer"]]);
  assert.ok(pdf.getPage(1).evaluateDisplayList().glyphs.filter(g => "Second".includes(g.unicode)).some(g => g.fontName.includes("Bold")));
});

it("restores PAGEBB through bounded group storage and isolates subsequent inputs", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = encode(String.raw`{\rtf1\pagebb First\par Second\par\pagebb Outer\par ${"{".repeat(260)}\pard Inner\par${"}".repeat(260)}Restored\line continuation\par\pard Reset\par}`);
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 6);
    assert.deepEqual(await Promise.all(Array.from({length: snapshot.count}, (_, index) => text.pageBreakBefore(snapshot, index))), [false, false, true, false, true, false]);
    const other = encode(String.raw`{\rtf1 Ordinary}`), next = await text.retain(await storage.append(other), other.length, true);
    assert.equal(await text.pageBreakBefore(next, 0), false);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves PAGEBB source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(recorded.cases[1]!.rtf), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel PAGEBB conversion");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
