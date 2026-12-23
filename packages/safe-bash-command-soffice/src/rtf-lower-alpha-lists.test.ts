import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-lower-alpha-lists.json" with {type: "json"};
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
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
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attribute(node, "c") ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}
// Exact RTF inputs and compact expectations recorded with LibreOffice WASM
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Letter numbering repeats after z: aa, bb, ... zz, aaa. No live oracle in tests.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`retains lowercase RTF numbering: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output), text = pdf.extractText();
    for (const label of sample.labels!) assert.ok(text.includes(label), text);
    for (const body of ["First item.", "Second item.", "AFTER."]) assert.ok(text.includes(body), text);
    // Large-label default-tab geometry is separate; qualify the original a/b case.
    if (sample.variant === "lower-alpha") {
      const origins = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => ["F", "S", "A"].includes(g.unicode));
      assert.equal(origins.length, sample.origins!.length);
      for (const [index, actual] of origins.entries()) {
        const expected = sample.origins![index]!;
        assert.equal(actual.unicode, expected.c);
        assert.ok(Math.abs(actual.matrix[4] - expected.x) < 0.02);
        assert.ok(Math.abs(792 - actual.baselineY - expected.y) < 0.02);
      }
    }
    return;
  }
  const parts = readZipArchiveEntries(output), docx = sample.target === "docx";
  const root = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const all = [...elements(root)], paragraphs = all.filter(node => node.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs);
  if (docx) {
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    assert.equal(attribute(numbering.find(n => n.localName === "numFmt")!, "val"), sample.format);
    assert.equal(attribute(numbering.find(n => n.localName === "start")!, "val"), String(sample.start));
    const ids = all.filter(n => n.localName === "numId").map(n => attribute(n, "val"));
    assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
    assert.ok(![...elements(paragraphs.at(-1)!)].some(n => n.localName === "numPr"));
  } else {
    const style = all.find(n => n.name === "text:list-level-style-number")!;
    assert.equal(attribute(style, "num-format"), sample.format);
    assert.equal(attribute(style, "num-letter-sync"), sample.letterSync);
    assert.equal(attribute(style, "start-value"), String(sample.start));
    assert.equal(all.filter(n => n.name === "text:list-item").length, 2);
    assert.equal(all.find(n => n.name === "office:text")!.children.at(-1)!.name, "text:p");
  }
});
for (const route of ["async", "command"] as const) it(`generates lowercase TXT labels and ignores stale cache (${route})`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "lower-alpha")!;
  const input = sample.rtf.replace("First item.", String.raw`{\listtext 99.\tab}First item.`).replace("Second item.", String.raw`{\listtext 99.\tab}Second item.`);
  assert.equal(decode(await convert(input, "txt", route)), "    a. First item.\n    b. Second item.\nAFTER.\n");
});
for (const sample of cases.filter(c => c.target === "pdf")) it(`uses recorded repeated-letter TXT labels (${sample.variant})`, async () => {
  assert.equal(decode(await convert(sample.rtf, "txt", "sync")), `    ${sample.labels![0]} First item.\n    ${sample.labels![1]} Second item.\nAFTER.\n`);
});

for (const failure of ["cancel", "label-limit", "publish"] as const)
it(`keeps lowercase list output atomic and releases storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error(failure);
  const sample = cases.find(c => c.target === "docx" && c.variant === "lower-alpha")!;
  const input = encode(failure === "label-limit" ? sample.rtf.replace("levelstartat1", "levelstartat500000") : sample.rtf);
  const target = failure === "label-limit" ? "txt" : "docx", previous = encode("previous output");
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
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${target}`, previous);
    let stderr = "";
    const conversion = runSofficeFileCli(["--convert-to", target, "/input.rtf"], {
      filesystem, signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    if (failure === "label-limit") {
      assert.equal((await conversion).exitCode, 1);
      assert.ok(stderr.includes("label exceeds supported size"), stderr);
    } else await assert.rejects(conversion, error => error === cancelled);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${target}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${target}`, "input.rtf"].sort());
  } finally {await fs.destroy();}
});
