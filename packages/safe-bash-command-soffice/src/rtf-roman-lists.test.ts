import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-roman-lists.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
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
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.localName === "c")?.value ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
const labels: Record<number, string[]> = {1: ["I", "II"], 9: ["IX", "X"], 49: ["XLIX", "L"], 99: ["XCIX", "C"]};
// Recorded LibreOffice WASM 2.7.2 outputs, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool in tests.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`imports native Roman lists: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output), text = pdf.extractText();
    let offset = 0;
    for (const label of labels[sample.start]!) {
      const position = text.indexOf(`${label}.`, offset);
      assert.ok(position >= offset, text);
      offset = position + label.length + 1;
    }
    for (const body of ["First item.", "Second item.", "AFTER."]) assert.ok(text.includes(body), text);
    // Longer labels cross default tabs, whose geometry is a separate concern.
    if (sample.start === 1) {
      const actual = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => ["I", "F", "S", "A"].includes(g.unicode));
      const expected = sample.glyphs!.filter(g => ["I", "F", "S", "A"].includes(g.c));
      assert.equal(actual.length, expected.length);
      for (const [index, glyph] of actual.entries()) {
        assert.equal(glyph.unicode, expected[index]!.c);
        assert.ok(Math.abs(glyph.matrix[4] - expected[index]!.x) < 0.02);
        assert.ok(Math.abs(792 - glyph.baselineY - expected[index]!.y) < 0.02);
      }
    }
  } else {
    const parts = readZipArchiveEntries(output), docx = sample.target === "docx";
    const root = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
    const paragraphs = [...elements(root)].filter(node => node.name === (docx ? "w:p" : "text:p"));
    assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
    if (docx) {
      const numbering = decode(parts.get("word/numbering.xml"));
      assert.ok(numbering.includes('w:numFmt w:val="upperRoman"'), numbering);
      assert.ok(numbering.includes(`w:start w:val="${sample.start}"`), numbering);
      const ids = [...elements(root)].filter(node => node.name === "w:numId").map(node => node.attributes.find(a => a.localName === "val")!.value);
      assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
      assert.ok(![...elements(paragraphs.at(-1)!)].some(node => node.name === "w:numPr"));
      assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="numbering.xml"'));
      assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/numbering.xml"'));
    } else {
      const body = decode(parts.get("content.xml"));
      assert.ok(body.includes('style:num-format="I"'), body);
      assert.ok(body.includes(`text:start-value="${sample.start}"`), body);
      assert.equal([...elements(root)].filter(node => node.name === "text:list-item").length, 2);
      assert.equal([...elements(root)].find(node => node.name === "office:text")!.children.at(-1)!.name, "text:p");
    }
  }
});

for (const route of ["async", "command"] as const) it(`generates Roman TXT labels and ignores stale cached text (${route})`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.start === 1)!;
  assert.equal(decode(await convert(sample.rtf, "txt", route)), "    I. First item.\n    II. Second item.\nAFTER.\n");
  const stale = sample.rtf.replace("First item.", String.raw`{\listtext 99.\tab} First item.`).replace("Second item.", String.raw`{\listtext 99.\tab} Second item.`);
  assert.equal(decode(await convert(stale, "txt", route)), "    I.  First item.\n    II.  Second item.\nAFTER.\n");
});

for (const failure of ["cancel", "label-range"] as const) it(`keeps Roman output atomic and releases storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled");
  const sample = cases.find(c => c.target === "docx" && c.start === 1)!;
  const input = encode(failure === "label-range" ? sample.rtf.replace("levelstartat1", "levelstartat20000000") : sample.rtf), previous = encode("previous output");
  const target = failure === "cancel" ? "docx" : "txt";
  const handles = new Set<unknown>(), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (failure === "cancel" && decode(bytes).includes("<w:numPr>")) {serialized = true; controller.abort(cancelled);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${target}`, previous);
    let diagnostic = "";
    const operation = runSofficeFileCli(["--convert-to", target, "/input.rtf"], {filesystem, signal: controller.signal,
      stdout: sinks.stdout, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "cancel") {await assert.rejects(operation, error => error === cancelled); assert.ok(serialized);}
    else {
      assert.equal((await operation).exitCode, 1);
      assert.ok(diagnostic.includes("Roman list number exceeds supported range"), diagnostic);
      const files = new Map([["/input.rtf", input], [`/input.${target}`, previous]]);
      assert.equal(runSofficeCliSync(["--convert-to", target, "/input.rtf"], files).exitCode, 1);
      assert.deepEqual(files.get(`/input.${target}`), previous);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${target}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${target}`, "input.rtf"].sort());
  } finally {await fs.destroy();}
});

for (const target of ["docx", "odt"] as const) it(`retains native Roman numbering when reopening ${target}`, async () => {
  const sample = cases.find(c => c.target === target && c.start === 1)!;
  const output = await convert(sample.rtf, target, "file"), next = target === "docx" ? "odt" : "docx";
  const files = new Map([[`/input.${target}`, output]]);
  const result = await runSofficeCli(["--convert-to", next, `/input.${target}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get(`/input.${next}`)!);
  const xml = decode(parts.get(next === "docx" ? "word/numbering.xml" : "content.xml"));
  assert.ok(xml.includes(next === "docx" ? 'w:numFmt w:val="upperRoman"' : 'style:num-format="I"'), xml);
  const root = parseXml(decode(parts.get(next === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  assert.deepEqual([...elements(root)].filter(n => n.name === (next === "docx" ? "w:p" : "text:p")).map(paragraphText), sample.paragraphs);
});

for (const route of ["sync", "file"] as const) it(`keeps Roman and decimal formats with their own counters (${route})`, async () => {
  const input = String.raw`{\rtf1{\*\listtable{\list{\listlevel\levelnfc1\levelstartat9}\listid1}{\list{\listlevel\levelnfc0\levelstartat7}\listid2}}{\*\listoverridetable{\listoverride\listid1\ls1}{\listoverride\listid2\ls2}}\pard\ls1 One\par\pard\ls2 Two\par\pard\ls1 Three\par\pard AFTER\par}`;
  assert.equal(decode(await convert(input, "txt", route)), "    IX. One\n    7. Two\n    X. Three\nAFTER\n");
});
