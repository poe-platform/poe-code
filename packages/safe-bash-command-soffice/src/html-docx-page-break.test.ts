import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-docx-page-break-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports and PDF rereads,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 56ec2d514694cb632f2b24a168cc4915a686edb8c718c59c23d741ab99a649d6.
// The transient empty reset source PDF is excluded; its DOCX reread is one page.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), document = parseXml(decode(parts.get("word/document.xml")));
  const paragraphs = [...elements(document)].filter(node => node.name === "w:p").map(p => ({
    text: [...elements(p)].filter(node => node.name === "w:t").map(node => node.text).join(""),
    pageBreak: [...elements(p)].some(node => node.name === "w:br" && node.attributes.some(a => a.name === "w:type" && a.value === "page"))
  }));
  return {parts, document, paragraphs};
}

for (const sample of cases) it(`preserves recorded HTML DOCX paragraph boundaries and reread pages: ${sample.name}`, () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.docx")!).paragraphs, sample.paragraphs);
  const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), sample.pages);
  assert.deepEqual(input, original);
});

it("changes only the page boundary, retaining runs, bookmarks, relationships and ZIP members", () => {
  const body = '<p id="Before"><a href="https://example.org"><b>Before</b></a></p>' +
    '<p STYLE><a href="#Before"><i>Target</i></a></p><p><span style="color:#123456">After</span></p>';
  const outputs = ["", 'style="page-break-before:always"'].map(style => {
    const files = new Map([["/input.html", encode(body.replace("STYLE", style))]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    return inspect(files.get("/input.docx")!);
  });
  const [plain, broken] = outputs;
  assert.deepEqual(broken!.paragraphs, cases.find(sample => sample.name === "before")!.paragraphs);
  broken!.parts.set("word/document.xml", encode(decode(broken!.parts.get("word/document.xml")).replace('<w:r><w:br w:type="page"/></w:r>', "")));
  assert.deepEqual(broken!.parts, plain!.parts);
});

it("suppresses an initial marker without changing the plain DOCX bytes", () => {
  const outputs = ["plain", "initial"].map(name => {
    const files = new Map([["/input.html", encode(cases.find(sample => sample.name === name)!.html)]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    return files.get("/input.docx");
  });
  assert.deepEqual(outputs[0], outputs[1]);
});

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`retains consecutive HTML DOCX boundaries through ${route}`, async t => {
  const sample = cases.find(sample => sample.name === "consecutive")!;
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.htm", input);
  const args = ["--headless", "--convert-to", "docx", "/input.htm"];
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).paragraphs, sample.paragraphs);
  assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
  assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.docx", "/input.htm"]);
});
