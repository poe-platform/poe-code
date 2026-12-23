import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-longer-spaces.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write() {}}};
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1));
  if (node.name === "text:tab" || node.name === "w:tab") return "\t";
  return node.content.map(part => part.kind === "text" ? part.text : part.kind === "element" ? text(part) : "").join("");
}
function paragraphs(bytes: Uint8Array, format: string): string[] {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "odt" ? "content.xml" : "word/document.xml")), {retainContent: true});
  const result: string[] = [];
  const visit = (node: XmlElement) => {
    if (node.name === "text:p" || node.name === "w:p") result.push(text(node));
    else for (const child of node.children) visit(child);
  };
  visit(root);
  return result;
}
async function convert(rtf: string, format: string, route: "file" | "sync" | "async" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", format, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// The TXT BOM is independent of the imported paragraph text.
for (const format of ["txt", "docx", "odt"] as const)
for (const route of format === "odt" ? ["file"] as const : ["file", "sync"] as const)
for (const sample of cases) it(`imports recorded longer spaces: ${sample.name} (${format}, ${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const output = await convert(sample.rtf, format, route);
  if (format === "txt") assert.equal(decode(output), sample.text + "\n");
  else assert.deepEqual(paragraphs(output, format), [sample.text]);
});
for (const route of ["command", "async"] as const) it(`exposes legacy substitution through ${route}`, async () => {
  const sample = cases[0]!;
  assert.deepEqual(paragraphs(await convert(sample.rtf, "docx", route), "docx"), [sample.text]);
});
for (const format of ["docx", "odt"] as const) it(`retains substituted characters on ${format} reread`, async () => {
  const sample = cases[0]!, output = await convert(sample.rtf, format, "file"), files = new Map([[`/saved.${format}`, output]]);
  const result = await runSofficeCli(["--convert-to", "txt", `/saved.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(files.get("/saved.txt")).trim(), sample.text);
});
for (const route of ["file", "sync"] as const) it(`restores fonts and preserves field and lexical decoding (${route})`, async () => {
  const input = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 Courier New;}}\f0 A  B{\f1 C  D}E  F{\field{\*\fldinst HYPERLINK "https://example.com/a  b"}{\fldrslt G  H}}I` + "\r\n" + String.raw`J\~K\par}`;
  const output = await convert(input, "docx", route);
  assert.deepEqual(paragraphs(output, "docx"), ["A\u2006 \u2006 BC  DE\u2006 \u2006 FG\u2006 \u2006 HIJ\u00a0K"]);
  const relationships = parseXml(decode(readZipArchiveEntries(output).get("word/_rels/document.xml.rels")));
  assert.ok(relationships.children.some(node => node.attributes.some(attribute => attribute.name === "Target" && attribute.value === "https://example.com/a%20%20b")));
});
for (const route of ["file", "sync"] as const) it(`substitutes spaces spanning a retained source page (${route})`, async () => {
  const prefix = String.raw`{\rtf1\ansi `, content = "A".repeat(4095 - prefix.length);
  const output = await convert(prefix + content + "    B}", "txt", route);
  assert.equal(decode(output), content + "\u2006 ".repeat(4) + "B\n");
});
for (const mode of ["output limit", "cancel"] as const) it(`keeps substituted text bounded and atomic on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = encode(cases[0]!.rtf), saved = encode("previous text"), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode === "cancel" && decode(bytes).includes("\u2006")) controller.abort(failure);
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", source); await writeFuseFile(fs, "/input.txt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks,
      limits: mode === "output limit" ? {maxOutputBytes: encode("Alpha   Beta\n").length + 1} : {}}),
    error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.rtf", "input.txt"]);
  } finally {await fs.destroy();}
});
for (const format of ["docx", "odt"] as const) it(`avoids double expansion in PDF after ${format} reread`, async () => {
  const input = cases[0]!.rtf;
  const direct = await convert(input, "pdf", "file"), saved = await convert(input, format, "file");
  const files = new Map([[`/saved.${format}`, saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/saved.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const distance = (bytes: Uint8Array) => {
    const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    assert.ok(!glyphs.some(glyph => glyph.unicode === "?"));
    return glyphs.find(glyph => glyph.unicode === "B")!.matrix[4] - glyphs.find(glyph => glyph.unicode === "A")!.matrix[4];
  };
  assert.ok(Math.abs(distance(files.get("/saved.pdf")!) - distance(direct)) < 0.2);
});
for (const route of ["file", "sync"] as const) it(`imports legacy header spaces as editable text (${route})`, async () => {
  const input = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}{\header A  B\par}Body\par}`;
  const entries = readZipArchiveEntries(await convert(input, "docx", route));
  const headers = [...entries].filter(([name]) => name.startsWith("word/header") && name.endsWith(".xml"));
  assert.equal(headers.length, 1);
  assert.equal(text(parseXml(decode(headers[0]![1]), {retainContent: true})), "A\u2006 \u2006 B");
});
for (const format of ["txt", "docx", "odt"] as const) it(`preserves substituted spaces at paragraph edges (${format})`, async () => {
  const output = await convert(String.raw`{\rtf1\ansi\pard   Alpha  \par}`, format, "file");
  const expected = "\u2006 \u2006 Alpha\u2006 \u2006 ";
  if (format === "txt") assert.equal(decode(output), expected + "\n");
  else assert.deepEqual(paragraphs(output, format), [expected]);
});
