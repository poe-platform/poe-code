import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-autonum/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") runs.push(event);
    step = parser.next(value);
  }
  return {runs, text: runs.map(run => run.value).join("")};
}

function fieldGroups(rtf: string) {
  const fields: Uint8Array[] = [];
  let start = rtf.indexOf("{\\field");
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0, "field group must close");
    fields.push(encode(rtf.slice(start, end)));
    start = rtf.indexOf("{\\field", end);
  }
  return fields;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Actual RTF excerpts have empty results, including authored caches 91/92/93.
// Explicit Arabic/ROMAN fields reopen as SEQ AutoNr and display 1/2/3 or I/II/III.
// Explicit roman reopens as i/ii/iii; a first-field restart of 5 yields v/vi/vii.
// ALPHABETIC/alphabetic reopens as A/B/C or a/b/c; first restart 5 gives
// E/F/G or e/f/g. Recorded DOCX rereads preserve the explicit format case.
// Unlike ODT literal formulas, these empty RTF results use the live counter.
// Bare aliases (including ARABIC/arabic) have a reference importer limitation: reread loses the name and
// displays empty text. Assert their exported structure, not live reread parity.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx 6698–6720, 7702–7705 attaches all aliases to AutoNr;
// ww8atr.cxx 2960–2968 exports the sequence name and numeric switch.
// RTF rereads retain LiberationSans 12 for explicit Arabic/ROMAN fields. An
// empty nested fldrslt with Arial 12 instead reopens as LiberationSerif 12;
// outer field properties restore all eight recorded comparison pages exactly.
// RtfAttributeOutput::{EndRunProperties,WriteField_Impl} scopes run properties
// around fields; RTFDocumentImpl::singleChar(cFieldSep, true) applies them at
// the instruction boundary, before any result text exists.
// Source attribution is not exact-build attestation. No live oracle runs in CI.
for (const reference of references) it(`retains editable body AUTONUM in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-autonum/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output);
    const fields = fieldGroups(rtf);
    const instruction = (value: string) => value.split("\\fldinst ")[1]!.split("}")[0]!.trim();
    assert.deepEqual(fields.map(field => instruction(decode(field))), reference.fields.map(instruction));
    assert.deepEqual(fields.map(field => inspect(field).text), reference.fields.map(field => inspect(encode(field)).text));
    assert.deepEqual(fields.map(field => inspect(field).text), ["", "", ""]);
    assert.ok(fields.every(field => !decode(field).includes("\\fldlock")));
    // Probe the instruction boundary, where an empty result has no text run
    // that could supply its character properties. This is not a live reread.
    const boundary = inspect(encode(rtf.replaceAll("{\\*\\fldinst", " X{\\*\\fldinst"))).runs.filter(run => run.value === "X");
    const surrounding = inspect(output).runs.find(run => run.value === "D")!;
    assert.equal(boundary.length, 3);
    assert.ok(surrounding.font > 0);
    assert.deepEqual(boundary.map(run => [run.font, run.size]), Array.from({length: 3}, () => [surrounding.font, 12]));
    for (const caption of ["Decision:  End.", "Body page two."])
      assert.ok(inspect(output).text.includes(caption));
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escapeXml(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/source.rtf")!;
}
for (const complex of [false, true]) it(`keeps one empty AUTONUM result across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "9".repeat(16383) + "🚀 {old} \\ cache\t\n";
  const output = await convert(run("Before ", "<w:b/>") + field('AUTONUM \\* ROMAN'.padEnd(256), run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('AUTONUMLGL \\* Arabic', run("92"), complex) + field('AUTONUMOUT', run("93"), complex)
    + run(" After", "<w:i/>") + field('SEQ Figure \\r 7 \\* ARABIC', run("77"), complex)
    + field('MERGEFIELD Name', run("Merge"), false) + field('IF 1 < 2 "Yes" "No"', run("Conditional"), true)
    + field("PAGE", run("99"), false));
  const rtf = decode(output), {runs, text} = inspect(output), fields = fieldGroups(rtf);
  assert.deepEqual(fields.map(field => inspect(field).text), ["", "", "", "77", "Merge", "Conditional", "1"]);
  assert.deepEqual(fields.slice(0, 4).map(field => decode(field).split("\\fldinst ")[1]!.split("}")[0]),
    ['SEQ AutoNr \\\\* ROMAN', 'SEQ AutoNr \\\\* ARABIC', 'SEQ AutoNr', 'SEQ Figure \\\\* ARABIC']);
  assert.equal(text, "Before  After77MergeConditional1\n");
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), "Before ");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), " After");
  assert.ok(!rtf.includes("fldlock"));
});

for (const format of ["ROMAN", "ARABIC", "arabic"])
for (const complex of [false, true]) it(`scopes empty AUTONUM character properties independently of adjacent text (${format}, ${complex})`, async () => {
  const surrounding = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const styled = '<w:rFonts w:ascii="Courier New"/><w:sz w:val="37"/><w:b/><w:i/><w:u w:val="double" w:color="0000FF"/><w:strike/><w:smallCaps/><w:color w:val="FF0000"/><w:highlight w:val="yellow"/><w:vertAlign w:val="superscript"/><w:kern w:val="2"/>';
  const control = '<w:rFonts w:ascii="Times New Roman"/><w:sz w:val="19"/><w:kern w:val="0"/>';
  const output = await convert(run("Before", surrounding)
    + field(`AUTONUM \\* ${format}`, run("91", styled), complex)
    + field('AUTONUM \\* Arabic', run("92", control), complex)
    + run("After", surrounding));
  const rtf = decode(output), fields = fieldGroups(rtf);
  assert.equal(fields.length, 2);
  const boundary = inspect(encode(rtf.replaceAll("{\\*\\fldinst", " X{\\*\\fldinst"))).runs.filter(run => run.value === "X");
  assert.equal(boundary.length, 2);
  for (const [index, family, size] of [[0, "Courier New", 18.5], [1, "Times New Roman", 9.5]] as const) {
    const run = boundary[index]!;
    assert.ok(rtf.includes(`{\\f${run.font}\\fnil ${family};}`));
    assert.equal(run.size, size);
    assert.equal(run.bold, index === 0);
    assert.equal(run.italic, index === 0);
    assert.equal(run.strike, index === 0);
    assert.equal(run.underline, index === 0 ? 2 : 0);
    assert.equal(run.color, index === 0 ? 0xff0000 : 0);
    assert.equal(run.highlight, index === 0 ? 0xffff01 : 0);
    assert.equal(run.script, index === 0 ? 1 : 0);
    assert.equal(run.autoKerning, index === 0);
  }
  const outer = decode(fields[0]).split("{\\*\\fldinst")[0]!;
  assert.ok(outer.includes("\\scaps"));
  assert.ok(outer.includes("\\ulc"));
  const {runs, text} = inspect(output);
  assert.equal(text, "BeforeAfter\n");
  for (const run of runs.filter(run => !run.paragraphEnd)) {
    assert.equal(run.size, 12);
    assert.ok(rtf.includes(`{\\f${run.font}\\fnil Arial;}`));
    assert.equal(run.bold || run.italic || run.strike || Boolean(run.underline) || Boolean(run.script), false);
    assert.equal(run.color, 0);
    assert.equal(run.highlight, 0);
  }
});

for (const complex of [false, true]) it(`keeps unsupported and oversized AUTONUM instructions as cached RTF text (${complex})`, async () => {
  const instructions = ['AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* ALPHABETIC'.padEnd(257), 'AUTONUM \\* ArAbIc', 'AUTONUM \\* MERGEFORMAT \\* ROMAN', 'AUTONUM \\* ROMAN \\* MERGEFORMAT', 'AUTONUM \\* MERGEFORMAT'.padEnd(257), 'AUTONUM extra', 'AUTONUM \\*', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\r 7', 'AUTONUM \\* UNKNOWN', 'AUTONUM'.padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.equal(fieldGroups(decode(output)).length, 0);
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length) + "\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF AUTONUM export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-autonum/autonum-simple-MERGEFORMAT.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst SEQ ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
