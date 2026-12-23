import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-list-identity.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const compact = (value: string) => value.split(/\s+/u).join("");
const body = ["First item.", "Second item.", "GAP.", "Third item.", "Fourth item.", "AFTER."];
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
function inspectEditable(output: Uint8Array, format: string, variant: string) {
  const parts = readZipArchiveEntries(output), docx = format === "docx", plain = variant === "plain";
  const root = parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true});
  const paragraphs = [...elements(root)].filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(text).filter(Boolean), body, "labels remain metadata, ordinary paragraphs remain literal");
  if (docx) {
    const ids = paragraphs.filter(p => text(p)).map(p => [...elements(p)].find(n => n.name === "w:numId")).map(n => n && attr(n, "w:val"));
    assert.deepEqual(ids.map(Boolean), plain ? [false, false, false, false, false, false] : [true, true, false, true, true, false]);
    if (!plain) {
      assert.ok(parts.has("word/numbering.xml"));
      const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
      for (const id of ids.filter(Boolean)) assert.ok(numbering.some(n => n.name === "w:num" && attr(n, "w:numId") === id));
      assert.ok(decode(parts.get("word/_rels/document.xml.rels")).includes('Target="numbering.xml"'));
      assert.ok(decode(parts.get("[Content_Types].xml")).includes('PartName="/word/numbering.xml"'));
    }
  } else {
    assert.equal([...elements(root)].filter(n => n.name === "text:list-item").length, plain ? 0 : 4);
    const flow = [...elements(root)].find(n => n.name === "office:text")!;
    for (const value of ["GAP.", "AFTER."]) assert.ok(flow.children.some(n => n.name === "text:p" && text(n) === value));
  }
}

// Exact RTF inputs and PDF text recorded with @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle runs in tests.
for (const sample of cases) it(`preserves definition identity: ${sample.target}/${sample.variant}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(encode(sample.rtf), "rtf", sample.target);
  if (sample.target === "pdf") assert.equal(compact(PdfDocument.load(output).extractText()), compact(sample.text));
  else {
    inspectEditable(output, sample.target, sample.variant);
    const pdf = await convert(output, sample.target, "pdf");
    assert.equal(compact(PdfDocument.load(pdf).extractText()), compact(sample.text), "native numbering survives reopening");
    const other = sample.target === "docx" ? "odt" : "docx";
    inspectEditable(await convert(output, sample.target, other), other, sample.variant);
  }
});

for (const sample of cases.filter(c => c.target === "pdf")) it(`preserves definition counters in synchronous PDF: ${sample.variant}`, async () => {
  const output = await convert(encode(sample.rtf), "rtf", "pdf", "sync");
  assert.equal(compact(PdfDocument.load(output).extractText()), compact(sample.text));
});

for (const route of ["async", "command"] as const) it(`applies independent starts through ${route}`, async () => {
  const sample = cases.find(c => c.target === "pdf" && c.variant === "override-second-separate")!;
  assert.equal(compact(decode(await convert(encode(sample.rtf), "rtf", "txt", route))), compact(sample.text));
});

for (const route of ["file", "sync"] as const) it(`initializes each definition only when its first selection is used (${route})`, async () => {
  // Derived controls: declaration order and zero must not act as a used-counter sentinel.
  const sample = cases.find(c => c.target === "pdf" && c.variant === "override-second")!;
  const source = sample.rtf.replaceAll("\\ls1\\ilvl0", "\\ls2\\ilvl0").replace("levelstartat7", "levelstartat0");
  const result = await convert(encode(source), "rtf", "txt", route);
  assert.equal(decode(result), "    0. First item.\n    1. Second item.\nGAP.\n    2. Third item.\n    3. Fourth item.\nAFTER.\n");
});

for (const failure of ["cancel", "range"] as const) it(`keeps overridden-list output atomic on ${failure}`, async t => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "override-second-separate")!;
  const input = encode(failure === "range" ? sample.rtf.replace("levelstartat7", "levelstartat2147483647") : sample.rtf);
  const previous = encode("previous DOCX"), fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancelled");
  const handles = new Set<unknown>(), write = PagedStorage.prototype.write;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (failure === "cancel" && decode(bytes).includes("<w:numPr>")) controller.abort(cancelled);
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, stdout: sinks.stdout, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "cancel") await assert.rejects(result, error => error === cancelled);
    else {
      assert.equal((await result).exitCode, 1); assert.ok(diagnostic.includes("RTF list counter exceeds numbering range"));
      const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
      assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files).exitCode, 1);
      assert.deepEqual(files.get("/input.docx"), previous);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
