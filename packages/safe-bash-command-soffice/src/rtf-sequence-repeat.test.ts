import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-sequence-repeat.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function sequences(bytes: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true}), nodes = [...elements(root)];
  const fields = nodes.filter(node => node.name === "text:sequence");
  if (fields.length) {
    assert.equal(attr(root, "ooow"), "http://openoffice.org/2004/writer");
    assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "name")), [...new Set(fields.map(node => attr(node, "name")))]);
  }
  return {paragraphs: nodes.filter(node => node.name === "text:p").map(text),
    fields: fields.map(node => ({name: attr(node, "name"), formula: attr(node, "formula"), format: attr(node, "num-format"), cache: text(node)}))};
}
const pdfText = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
type Route = "command" | "file" | "sync" | "async";
async function convert(input: Uint8Array, format: string, route: Route) {
  const original = input.slice(), path = "/input.rtf", args = ["--headless", "--convert-to", format, "--outdir", "/output", path];
  if (route === "sync" || route === "async") {
    const files = new Map([[path, input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, path, input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, path), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. ODT retains repeat-current;
// PDF evaluates 1/1/2 while editable/TXT caches stay authored. The reference
// DOCX export loses the repeat switch and rereads 1/2/3: it is not a fidelity oracle.
// ODT field assertions use the recorded live formulas; the reference rereads
// run in WASM. This suite covers RTF import, not our separate ODT PDF evaluator.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`keeps RTF repeat-current and ordinary controls: ${reference.name} (${route})`, async () => {
  const input = encode(reference.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  assert.equal(pdfText(await convert(input, "pdf", route)), reference.pdfText.split("\n").join(""));
  assert.deepEqual(decode(await convert(input, "txt", route)).split("\n").filter(Boolean), reference.paragraphs);
  if (route !== "sync" && reference.name.startsWith("odt-")) {
    const odt = await convert(input, "odt", route);
    assert.deepEqual(sequences(odt), {paragraphs: reference.paragraphs, fields: reference.fields});
  }
});

for (const route of ["file", "async"] as const) it(`shares repeat-current behavior through the ${route} API`, async () => {
  const reference = references[0]!, input = encode(reference.rtf);
  assert.equal(pdfText(await convert(input, "pdf", route)), reference.pdfText.split("\n").join(""));
  assert.deepEqual(sequences(await convert(input, "odt", route)).fields, reference.fields);
});

const field = (instruction: string, cache = "99") => `{\\field{\\*\\fldinst ${instruction.replaceAll("\\", "\\\\")}}{\\fldrslt ${cache}}}`;
const source = (body: string) => encode(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\pard\\plain\\f0\\fs24 ${body}\\par}`);

for (const route of ["command", "sync"] as const) it(`repeats only its named counter once across styled cache runs (${route})`, async () => {
  const instructions = ["SEQ Figure \\* ARABIC", "SEQ Table \\* ARABIC", "SEQ Figure \\c \\* ARABIC", "SEQ Figure \\* ARABIC", "SEQ Table \\* ARABIC \\c", "SEQ Table \\* ARABIC"];
  const input = source(instructions.map(instruction => field(instruction, "{\\b 9}{\\i 9}")).join(" "));
  const output = await convert(input, "pdf", route);
  assert.equal(pdfText(output), "1 1 1 2 1 2");
  if (route !== "sync") {
    const odt = sequences(await convert(input, "odt", route));
    assert.deepEqual(odt.fields.map(item => item.cache), instructions.map(() => "99"));
    assert.deepEqual(odt.fields.map(item => item.formula), ["ooow:Figure+1", "ooow:Table+1", "ooow:Figure", "ooow:Figure+1", "ooow:Table", "ooow:Table+1"]);
  }
  const control = await convert(source("{\\b 1} {\\b 1} {\\b 1} {\\b 2} {\\b 1} {\\b 2}"), "pdf", route);
  assert.deepEqual(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs,
    PdfDocument.load(control).getPage(0).evaluateDisplayList().glyphs);
});

for (const route of ["command", "sync"] as const) it(`keeps malformed repeat switches opaque and ignores hidden fields (${route})`, async () => {
  const invalid = ["SEQ Figure \\c \\c", "SEQ Figure \\c 7", "SEQ Figure \\c \\h", "SEQ Figure \\c".padEnd(257)];
  const input = source(field("SEQ Figure \\* ARABIC") + " "
    + `{\\*\\unknown ${field("SEQ Figure \\* ARABIC")}}`
    + invalid.map(instruction => field(instruction, "OLD")).join(" ") + " "
    + field("SEQ Figure \\c \\* ARABIC") + " " + field("SEQ Figure \\* ARABIC"));
  assert.equal(pdfText(await convert(input, "pdf", route)), "1 OLD OLD OLD OLD 1 2");
  if (route !== "sync") assert.deepEqual(sequences(await convert(input, "odt", route)).fields.map(item => item.formula), ["ooow:Figure+1", "ooow:Figure", "ooow:Figure+1"]);
});

it("keeps a long styled repeat cache as one editable occurrence", async () => {
  const cache = "x".repeat(16383) + "tail";
  const input = source(field("SEQ Figure \\* ARABIC") + " "
    + field("SEQ Figure \\c \\* ARABIC".padEnd(256), `{\\b ${cache.slice(0, 16383)}}{\\i ${cache.slice(16383)}}`) + " "
    + field("SEQ Figure \\* ARABIC"));
  assert.equal(pdfText(await convert(input, "pdf", "command")), "1 1 2");
  const odt = sequences(await convert(input, "odt", "command"));
  assert.deepEqual(odt.fields.map(item => item.cache), ["99", cache, "99"]);
  assert.deepEqual(odt.fields.map(item => item.formula), ["ooow:Figure+1", "ooow:Figure", "ooow:Figure+1"]);
});

for (const format of ["odt", "pdf"] as const) for (const failure of ["quota", "cancel"] as const)
it(`keeps repeat-current ${format} output atomic and releases storage (${failure})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(references[0]!.rtf), previous = encode("existing output");
  const controller = new AbortController(), scratch = new Set<unknown>();
  let cancelled = false;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      const [parent, name, chunks, options] = args;
      return fs.publish!(parent, name, (async function* () {
        for await (const bytes of chunks) {if (failure === "cancel") {cancelled = true; controller.abort();} yield bytes;}
      })(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, `/input.${format}`, previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem, signal: controller.signal,
      ...(failure === "quota" ? {limits: {maxOutputBytes: 32}} : {}),
      stdout: {async write() {if (format === "odt" && failure === "cancel") {cancelled = true; controller.abort();}}}, stderr: {async write() {}}}),
    failure === "quota" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    if (failure === "cancel") assert.ok(cancelled);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.rtf"].sort());
  } finally {await fs.destroy();}
});

it("starts named counters afresh for each input in one invocation", async () => {
  const input = encode(references[0]!.rtf), files = new Map([["/first.rtf", input], ["/second.rtf", input.slice()]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/first.rtf", "/second.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const name of ["first", "second"]) {
    assert.equal(pdfText(files.get(`/${name}.pdf`)!), references[0]!.pdfText.split("\n").join(""));
    assert.deepEqual(files.get(`/${name}.rtf`), input);
  }
});
