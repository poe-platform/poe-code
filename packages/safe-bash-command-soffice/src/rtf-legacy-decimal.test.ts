import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-legacy-decimal.json" with {type: "json"};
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
// Clean inputs and native list structure recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Only PN/PNLVLBODY/PNDEC is covered here; cached labels, affixes and starts are separate.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`imports native legacy decimal lists: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route), plain = sample.variant === "plain";
  if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output), text = pdf.extractText();
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode.trim()).join(""), sample.text);
    assert.ok(text.includes("First item.") && text.includes("Second item.") && text.includes("AFTER."), text);
  } else {
    const parts = readZipArchiveEntries(output);
    const root = parseXml(decode(parts.get(sample.target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
    const paragraphs = [...elements(root)].filter(node => node.name === (sample.target === "docx" ? "w:p" : "text:p"));
    assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
    if (sample.target === "docx") {
      const body = decode(parts.get("word/document.xml")), numbering = decode(parts.get("word/numbering.xml"));
      assert.equal(body.split("<w:numPr>").length - 1, plain ? 0 : 2, body);
      assert.equal(numbering.includes('w:numFmt w:val="decimal"'), !plain, numbering);
      if (!plain) assert.ok(numbering.includes('w:start w:val="1"'), numbering);
      assert.ok(![...elements(paragraphs.at(-1)!)].some(node => node.localName === "numPr"));
      if (!plain) {
        const ids = [...elements(root)].filter(node => node.localName === "numId").map(node => node.attributes.find(a => a.localName === "val")!.value);
        assert.equal(ids[0], ids[1]);
        assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="numbering.xml"'));
        assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/numbering.xml"'));
      }
    } else {
      const body = decode(parts.get("content.xml"));
      assert.equal(body.includes("<text:list "), !plain, body);
      assert.equal([...elements(root)].filter(node => node.name === "text:list-item").length, plain ? 0 : 2);
      const flow = [...elements(root)].find(node => node.name === "office:text")!;
      assert.equal(flow.children.at(-1)!.name, "text:p");
      if (!plain) {
        const list = flow.children.find(node => node.name === "text:list")!;
        const styleName = list.attributes.find(a => a.name === "text:style-name")!.value;
        const styles = [...elements(root), ...elements(parseXml(decode(parts.get("styles.xml"))))];
        const style = styles.find(node => node.name === "text:list-style" && node.attributes.some(a => a.name === "style:name" && a.value === styleName))!;
        const level = style.children.find(node => node.name === "text:list-level-style-number")!;
        assert.equal(level.attributes.find(a => a.name === "text:start-value")?.value, "1");
        assert.ok(!list.children[1]!.attributes.some(a => a.name === "text:start-value"), "second item continues without restarting");
      }
    }
  }
});
for (const route of ["async", "command"] as const) it(`renders legacy decimal counters through ${route}`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "decimal")!;
  assert.equal(decode(await convert(sample.rtf, "txt", route)), "    1. First item.\n    2. Second item.\nAFTER.\n");
});

for (const route of ["sync", "file"] as const) it(`scopes legacy selection, continues counters and isolates modern definitions (${route})`, async () => {
  const input = String.raw`{\rtf1\dntblnsbdb{\*\listtable{\list{\listlevel\levelnfc0\levelstartat7}\listid0}}{\*\listoverridetable{\listoverride\listid0\ls1}}\pard{\*\pn\pnlvlbody\pndec{\pntxta.}}One\line continuation\par{\pard GAP\par}Two\par\pard\ls1 Modern\par\pard{\*\pn\pnlvlbody\pndec{\pntxta.}}Three\par\pard AFTER\par}`;
  assert.equal(decode(await convert(input, "txt", route)), "    1. One\ncontinuation\nGAP\n    2. Two\n    7. Modern\n    3. Three\nAFTER\n");
});

for (const route of ["sync", "file"] as const) it(`retains empty legacy items and Unicode body text (${route})`, async () => {
  const source = cases.find(c => c.target === "pdf" && c.variant === "decimal")!.rtf
    .replace("First item.", "").replace("Second item.", String.raw`\u-10179?\u-8704?`);
  assert.equal(decode(await convert(source, "txt", route)), "    1. \n    2. 😀\nAFTER.\n");
});

it("keeps legacy metadata hidden and skips binary destination payloads", async () => {
  const input = String.raw`{\rtf1\dntblnsbdb{\*\unknown{\*\pn\pnlvlbody\pndec}}PLAIN\par\pard{\*\pn\pnlvlbody\pndec{\pntxta\bin3 {}}.}}One\par\pard AFTER\par}`;
  assert.equal(decode(await convert(input, "txt", "sync")), "PLAIN\n    1. One\nAFTER\n");
});

for (const failure of ["cancel", "output-limit", "publish"] as const)
it(`keeps legacy decimal-list output atomic and releases storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error(failure);
  const sample = cases.find(c => c.target === "docx" && c.variant === "decimal")!;
  const input = encode(sample.rtf), previous = encode("previous DOCX");
  const write = PagedStorage.prototype.write, handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publish") throw cancelled; return fs.publish!(...args);}
  };
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:numPr>")) {serialized = true; if (failure === "cancel") controller.abort(cancelled);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {},
      ...sinks
    });
    await assert.rejects(operation, error => failure === "output-limit" ? error instanceof RangeError : error === cancelled);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"] as const) it(`retains editable legacy decimal metadata when reopening ${format}`, async () => {
  const sample = cases.find(c => c.target === format && c.variant === "decimal")!;
  const output = await convert(sample.rtf, format, "command");
  const target = format === "docx" ? "odt" : "docx", files = new Map([[`/input.${format}`, output]]);
  const result = await runSofficeCli(["--convert-to", target, `/input.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get(`/input.${target}`)!);
  const root = parseXml(decode(parts.get(target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const paragraphs = [...elements(root)].filter(node => node.name === (target === "docx" ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
  if (target === "docx") {
    assert.equal([...elements(root)].filter(node => node.localName === "numPr").length, 2);
    assert.ok(decode(parts.get("word/numbering.xml")).includes('w:start w:val="1"'));
  } else {
    assert.equal([...elements(root)].filter(node => node.name === "text:list-item").length, 2);
    assert.ok(decode(parts.get("content.xml")).includes('text:start-value="1"'));
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode.trim()).join(""), "1.Firstitem.2.Seconditem.AFTER.", "native numbering survives rereading");
  }
});
