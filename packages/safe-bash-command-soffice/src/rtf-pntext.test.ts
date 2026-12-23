import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-pntext.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "/input.rtf"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/input.${target}`)! : await readFuseFile(fs, `/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:tab" || node.name === "w:tab") return "\t";
  if (node.name === "text:s") return " ".repeat(Number(attribute(node, "c") ?? 1));
  return node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
}

// Exact clean inputs recorded with @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Absent, correct and stale
// PNTEXT caches have identical body paragraphs and PDF pixels at 72/144/288 DPI.
// Native numbering remains decimal 1/2; caches are never editable body text.
for (const sample of cases) for (const route of sample.target === "odt" ? ["file"] as const : ["file", "sync"] as const)
it(`ignores legacy numbering caches in ${sample.target} (${route})`, async () => {
  const outputs = [];
  for (const source of sample.sources) {
    assert.equal(createHash("sha256").update(source.rtf).digest("hex"), source.sha256);
    outputs.push(await convert(source.rtf, sample.target, route));
  }
  if (sample.target === "pdf") {
    const pages = outputs.map(output => PdfDocument.load(output).getPage(0).evaluateDisplayList());
    const glyphs = pages.map(page => page.glyphs.map(g => ({text: g.unicode, matrix: g.matrix})));
    assert.deepEqual(glyphs[1], glyphs[0]);
    assert.deepEqual(glyphs[2], glyphs[0]);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "1.First item.2.Second item.AFTER.");
    return;
  }
  const archives = outputs.map(readZipArchiveEntries), docx = sample.target === "docx";
  for (const part of docx ? ["word/document.xml", "word/numbering.xml"] : ["content.xml", "styles.xml"]) {
    assert.equal(decode(archives[1]!.get(part)), decode(archives[0]!.get(part)), part);
    assert.equal(decode(archives[2]!.get(part)), decode(archives[0]!.get(part)), part);
  }
  const all = [...elements(parseXml(decode(archives[0]!.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = all.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(text), ["First item.", "Second item.", "AFTER."]);
  if (docx) {
    const numbering = [...elements(parseXml(decode(archives[0]!.get("word/numbering.xml"))))];
    assert.equal(attribute(numbering.find(n => n.localName === "numFmt")!, "val"), "decimal");
    assert.equal(attribute(numbering.find(n => n.localName === "lvlText")!, "val"), "%1.");
    assert.equal(all.filter(n => n.localName === "numPr").length, 2);
    assert.ok(![...elements(paragraphs[2]!)].some(n => n.localName === "numPr"));
  } else {
    assert.equal(attribute(all.find(n => n.name === "text:list-level-style-number")!, "num-format"), "1");
    assert.equal(all.filter(n => n.name === "text:list-item").length, 2);
    assert.equal(all.find(n => n.name === "office:text")!.children.at(-1)!.name, "text:p");
  }
});

for (const route of ["command", "async"] as const) it(`generates TXT numbering independently of PNTEXT (${route})`, async () => {
  // These DOCX-default inputs are byte-identical to the recorded TXT sources.
  for (const source of cases[0]!.sources)
    assert.equal(decode(await convert(source.rtf, "txt", route)), "    1. First item.\n    2. Second item.\nAFTER.\n");
});

it("skips nested cache content while preserving adjacent ordinary groups and reset text", async () => {
  const rtf = String.raw`{\rtf1\ansi {\pntext 99.{\b cached}\u8226?\tab}{\b First}{\unknown  item.}\par\pard AFTER.\par}`;
  assert.equal(decode(await convert(rtf, "txt", "sync")), "First item.\nAFTER.\n");
});

for (const failure of ["cancel", "publish"] as const) it(`keeps cached-list conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error(failure), handles = new Set<unknown>();
  const input = encode(cases[0]!.sources[2]!.rtf), previous = encode("previous output");
  const filesystem = {...fs,
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); if (failure === "cancel") controller.abort(error); return fs.read(...args);},
    async publish() {throw error;}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}
    }), actual => actual === error);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
