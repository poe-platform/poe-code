import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-sequence-restart.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const pdfText = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
type Route = "sync" | "async" | "file" | "command";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(input: Uint8Array, format: string, route: Route) {
  const original = input.slice(), source = "/input.rtf", target = `/output/input.${format}`;
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", source];
  if (route === "sync" || route === "async") {
    const files = new Map([[source, input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(target)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, source, input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, source), original);
    return await readFuseFile(fs, target);
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. PDF refreshes counters; ODT and TXT
// preserve authored caches. The reference DOCX export loses the restart switch.
for (const route of ["command", "sync"] as const) for (const reference of references)
it(`evaluates RTF SEQ restart only for PDF: ${reference.name} (${route})`, async () => {
  const input = encode(reference.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const output = await convert(input, "pdf", route);
  assert.equal(pdfText(output), reference.pdfText.split("\n").join(""));
  if (reference.counterGlyphs.length) {
    const counters = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs
      .filter(glyph => glyph.unicode && "0123456789".includes(glyph.unicode));
    assert.deepEqual(counters.map(glyph => glyph.unicode), reference.counterGlyphs.map(glyph => glyph.text));
    for (const [index, glyph] of counters.entries()) {
      assert.ok(Math.abs(glyph.matrix[4]! - reference.counterGlyphs[index]!.x) < 0.001);
      assert.ok(Math.abs(glyph.baselineY - reference.counterGlyphs[index]!.y) < 0.001);
    }
  }
  assert.equal(decode(await convert(input, "txt", route)).split("\n").filter(Boolean).join("\n"), reference.paragraphs.join("\n"));
});

for (const reference of references.filter(reference => reference.name.startsWith("odt-")))
it(`retains the RTF SEQ reset formula and caches in ODT: ${reference.name}`, async () => {
  const output = await convert(encode(reference.rtf), "odt", "command");
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => ({name: attr(node, "name"), formula: attr(node, "formula"), numberFormat: attr(node, "num-format"), cache: text(node)})), reference.fields);
  assert.deepEqual(nodes.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "name")), [...new Set(reference.fields.map(field => field.name))]);
  if (reference.fields.length) assert.equal(attr(root, "ooow"), "http://openoffice.org/2004/writer");
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), reference.paragraphs);
});

for (const route of ["async", "file"] as const)
it(`evaluates the recorded restart through the ${route} API`, async () => {
  assert.equal(pdfText(await convert(encode(references[0]!.rtf), "pdf", route)), references[0]!.pdfText.split("\n").join(""));
});

const field = (instruction: string, cache = "99") => `{\\field{\\*\\fldinst ${instruction.replaceAll("\\", "\\\\")}}{\\fldrslt ${cache}}}`;
const document = (body: string) => encode(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\f0\\fs24 ${body}\\par}`);
for (const route of ["command", "sync"] as const)
it(`keeps resets independent and preserves split styled caches (${route})`, async () => {
  const instructions = ["SEQ Figure \\* ARABIC", "SEQ Table \\* ARABIC", "SEQ Figure \\* ARABIC \\r 7", "SEQ Table \\* ARABIC", "SEQ Figure \\* ARABIC"];
  const input = document(instructions.map(instruction => field(instruction, String.raw`{\b 9}{\i 9}`)).join(" / "));
  assert.equal(pdfText(await convert(input, "pdf", route)), "1 / 1 / 7 / 2 / 8");
  if (route === "command") {
    const root = parseXml(decode(readZipArchiveEntries(await convert(input, "odt", route)).get("content.xml")), {retainContent: true});
    const nodes = [...elements(root)], fields = nodes.filter(node => node.name === "text:sequence");
    assert.deepEqual(fields.map(node => [attr(node, "name"), attr(node, "formula"), text(node)]),
      instructions.map((instruction, index) => [instruction.split(" ")[1], index === 2 ? "ooow:7" : `ooow:${instruction.split(" ")[1]}+1`, "99"]));
    assert.ok(nodes.some(node => attr(node, "font-weight") === "bold"));
  }
  assert.equal(decode(await convert(input, "txt", route)).trim(), "99 / 99 / 99 / 99 / 99");
});

for (const route of ["command", "sync"] as const)
it(`leaves malformed and hidden restarts opaque (${route})`, async () => {
  const invalid = ["SEQ Figure \\r", "SEQ Figure \\r 7.5 \\* ARABIC", "SEQ Figure \\r 7+1", "SEQ Figure \\r -", "SEQ Figure \\r 7 \\r 8", "SEQ Figure \\r 7 \\c", "SEQ Figure \\r 7".padEnd(257)];
  const input = document(field("SEQ Figure \\* ARABIC") + " / " + invalid.map(instruction => field(instruction)).join(" / ")
    + `{\\*\\unknown ${field("SEQ Figure \\r 42 \\* ARABIC")}} / ` + field("SEQ Figure \\* ARABIC"));
  assert.equal(pdfText(await convert(input, "pdf", route)), ["1", ...invalid.map(() => "99"), "2"].join(" / "));
  if (route === "command") {
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(await convert(input, "odt", route)).get("content.xml")), {retainContent: true}))];
    assert.deepEqual(nodes.filter(node => node.name === "text:sequence").map(node => attr(node, "formula")), ["ooow:Figure+1", "ooow:Figure+1"]);
  }
});

it("preserves exact ODT restart operands and rejects unsafe PDF counters atomically", async () => {
  const input = document(field("SEQ Figure \\r 9007199254740992 \\* ARABIC"));
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(await convert(input, "odt", "command")).get("content.xml")), {retainContent: true}))];
  assert.equal(attr(nodes.find(node => node.name === "text:sequence")!, "formula"), "ooow:9007199254740992");
  const previous = encode("previous PDF"), files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.rtf"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported RTF sequence value"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const format of ["pdf", "odt"] as const) for (const failure of ["cancel", "output-limit", "write"] as const)
it(`keeps sequence restart output atomic and releases storage on ${failure} (${format})`, async () => {
  const input = encode(references[0]!.rtf), previous = encode("previous output"), fs = createMemoryFuseFileSystem();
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
      limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks}),
    error => failure === "output-limit" ? error instanceof RangeError : error === failed);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
  } finally {await fs.destroy();}
});
