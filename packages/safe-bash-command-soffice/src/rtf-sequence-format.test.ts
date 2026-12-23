import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-sequence-format.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "instrText") return "";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function nodes(output: Uint8Array, format: string) {
  return [...elements(parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
}
const pdfText = (output: Uint8Array) => PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
type Route = "sync" | "async" | "file" | "command";
async function convert(input: Uint8Array, format: string, route: Route, extension = "rtf") {
  const original = input.slice(), path = `/input.${extension}`;
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", path];
  if (route === "sync" || route === "async") {
    const files = new Map([[path, input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, path, input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, path), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Editable/TXT exports preserve 99;
// PDF refreshes named counters with each occurrence's authored numeric format.
for (const route of ["command", "sync"] as const) for (const sample of references.filter(sample => route !== "sync" || sample.name.startsWith("docx-")))
it(`retains RTF SEQ numeric formats and caches: ${sample.name} (${route})`, async () => {
  const format = sample.name.startsWith("docx-") ? "docx" : "odt", input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, format, route), content = nodes(output, format);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), sample.paragraphs);
  assert.deepEqual(content.filter(node => node.localName === "instrText").map(node => node.text.trim()), sample.instructions.map(value => value.trim()));
  assert.deepEqual(content.filter(node => node.localName === "sequence").map(node => ({name: attr(node, "name"), formula: attr(node, "formula"), format: attr(node, "num-format"), cache: text(node)})), sample.sequences);
  const pdf = await convert(input, "pdf", route);
  assert.equal(pdfText(pdf), sample.pdfText.split("\n").join(""));
  const glyphs = PdfDocument.load(pdf).getPage(0).evaluateDisplayList().glyphs;
  for (const expected of sample.counterGlyphs) assert.ok(glyphs.some(glyph => glyph.unicode === expected.text &&
    Math.abs(glyph.matrix[4]! - expected.x) < 0.001 && Math.abs(glyph.baselineY - expected.y) < 0.001), JSON.stringify(expected));
  assert.deepEqual(decode(await convert(input, "txt", route)).split("\n").filter(Boolean), sample.paragraphs);
  if (!sample.name.endsWith("plain")) {
    // Recorded ODT PDF rereads use WASM; this implementation's ODT PDF path
    // retains caches. Verify its live format/formula through DOCX instead.
    if (format === "docx") assert.equal(pdfText(await convert(output, "pdf", "command", format)), sample.pdfText.split("\n").join(""));
    const other = format === "docx" ? "odt" : "docx";
    const reread = nodes(await convert(output, other, "command", format), other);
    const matching = references.find(reference => reference.name === sample.name.replace(format, other))!;
    assert.deepEqual(reread.filter(node => node.localName === "instrText").map(node => node.text.trim()), matching.instructions.map(value => value.trim()));
    assert.deepEqual(reread.filter(node => node.localName === "sequence").map(node => ({name: attr(node, "name"), formula: attr(node, "formula"), format: attr(node, "num-format"), cache: text(node)})), matching.sequences);
  }
});

for (const route of ["async", "file"] as const) it(`supports RTF numeric formats through ${route}`, async () => {
  const sample = references[0]!;
  assert.equal(pdfText(await convert(encode(sample.rtf), "pdf", route)), sample.pdfText.split("\n").join(""));
});

const field = (instruction: string, cache = "99") => `{\\field{\\*\\fldinst ${instruction.replaceAll("\\", "\\\\")}}{\\fldrslt ${cache}}}`;
const document = (body: string) => encode(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\f0\\fs24 ${body}\\par}`);

for (const route of ["command", "sync"] as const) it(`formats occurrences independently of named counter state (${route})`, async () => {
  const instructions = ['SEQ Figure \\* ROMAN', 'SEQ Table \\* alphabetic', 'SEQ Figure \\* roman',
    'SEQ Figure \\r 7 \\* ROMAN', 'SEQ Figure \\c \\* alphabetic', 'SEQ Table \\* ALPHABETIC', 'SEQ Figure \\* ARABIC'];
  const input = document(instructions.map(instruction => field(instruction, String.raw`{\b 9}{\i 9}`)).join(" / "));
  assert.equal(pdfText(await convert(input, "pdf", route)), "I / a / ii / VII / g / B / 8");
  assert.equal(decode(await convert(input, "txt", route)).trim(), instructions.map(() => "99").join(" / "));
  const format = route === "sync" ? "docx" : "odt", content = nodes(await convert(input, format, route), format);
  assert.equal(content.filter(node => node.localName === "p").map(text).join(""), instructions.map(() => "99").join(" / "));
  if (format === "odt") {
    assert.deepEqual(content.filter(node => node.localName === "sequence").map(node => [attr(node, "name"), attr(node, "formula"), attr(node, "num-format")]), [
      ["Figure", "ooow:Figure+1", "I"], ["Table", "ooow:Table+1", "a"], ["Figure", "ooow:Figure+1", "i"],
      ["Figure", "ooow:7", "I"], ["Figure", "ooow:Figure", "a"], ["Table", "ooow:Table+1", "A"], ["Figure", "ooow:Figure+1", "1"]]);
    assert.ok(content.some(node => attr(node, "font-weight") === "bold"));
    assert.ok(content.some(node => attr(node, "font-style") === "italic"));
  } else {
    assert.ok(content.some(node => node.name === "w:b"));
    assert.ok(content.some(node => node.name === "w:i"));
  }
});

for (const route of ["command", "sync"] as const) it(`keeps unsupported formats opaque without advancing counters (${route})`, async () => {
  const invalid = ['SEQ Figure \\* Roman', 'SEQ Figure \\* __proto__', 'SEQ Figure \\* ROMAN \\* roman',
    'SEQ Figure \\* ROMAN'.padEnd(257), 'SEQ Figure \\*', 'SEQ Figure \\* ROMAN \\h'];
  const input = document(field('SEQ Figure \\* ROMAN') + " / " + invalid.map(instruction => field(instruction)).join(" / ")
    + `{\\*\\unknown ${field('SEQ Figure \\* ROMAN')}} / ` + field('SEQ Figure \\* ARABIC'));
  assert.equal(pdfText(await convert(input, "pdf", route)), ["I", ...invalid.map(() => "99"), "2"].join(" / "));
});

it("bounds Roman expansion before replacing an existing PDF", async () => {
  const input = document(field('SEQ Figure \\r 17000000 \\* ROMAN')), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("Roman list number exceeds supported range"), diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const format of ["pdf", "odt"] as const) for (const failure of ["cancel", "output-limit", "write"] as const)
it(`keeps numeric format output atomic and releases storage on ${failure} (${format})`, async () => {
  const input = encode(references[4]!.rtf), previous = encode("previous output"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), failed = new Error(failure), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {
      if (format === "odt" && args[1]?.access === "write") {
        if (failure === "write") throw failed;
        if (failure === "cancel") controller.abort(failed);
      }
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "write") throw failed;
      if (failure === "cancel") controller.abort(failed);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem, signal: controller.signal,
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "output-limit" ? error instanceof RangeError : error === failed);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
  } finally {await fs.destroy();}
});
