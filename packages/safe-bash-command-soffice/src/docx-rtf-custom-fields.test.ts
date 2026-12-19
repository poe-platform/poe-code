import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-custom-fields/expected.json" with {type: "json"};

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
// RTF locks matching/stale strings and typed caches alike, independently of ODT
// fixed flags. Actual WASM DOCX rereads restore the quoted property identity,
// including custom Title. MERGEFORMAT is normalized away. No live oracle.
for (const reference of references) it(`retains locked body DOCPROPERTY in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-custom-fields/${reference.name}.docx`, import.meta.url)));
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
    const groups = fieldGroups(rtf);
    assert.equal(groups.length, 1);
    assert.ok(decode(groups[0]).startsWith('{\\field\\fldlock{\\*\\fldinst DOCPROPERTY "' + reference.property + '"}'), rtf);
    assert.equal(reference.field, '{\\field\\fldlock{\\*\\fldinst  DOCPROPERTY "' + reference.property + '"}{\\fldrslt ' + reference.cache + '}}');
    assert.ok(inspect(output).text.includes(`Decision: ${reference.cache} End.`));
    assert.deepEqual(groups.map(field => inspect(field).text), [reference.cache]);
    assert.ok(!rtf.includes("\\fldinst TITLE"));
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean, locked = false) {
  const lock = locked ? ' w:fldLock="true"' : "";
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"${lock}/></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escapeXml(instruction)}"${lock}>${cache}</w:fldSimple>`;
}
function document(body: string, name = "Client Name", value = "Ada Lovelace") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`),
    "docProps/custom.xml": encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><c:property name="${escapeXml(name)}"><v:lpwstr>${escapeXml(value)}</v:lpwstr></c:property></c:Properties>`)
  });
}
async function convert(body: string, name?: string, value?: string) {
  const files = new Map([["/source.docx", document(body, name, value)]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/source.rtf")!;
}
for (const complex of [false, true]) it(`keeps one RTF field across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('DOCPROPERTY "Client Name" \\* MERGEFORMAT', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('DOCPROPERTY "Client Name"', run("Other"), complex, true) + run(" After")
    + field("PAGE", run("99"), false) + field("UNKNOWN", run("opaque"), false));
  const rtf = decode(output), {runs, text} = inspect(output);
  assert.equal(rtf.split("\\fldinst DOCPROPERTY ").length - 1, 2);
  assert.equal(rtf.split("\\fldlock").length - 1, 2);
  assert.ok(rtf.includes('{\\*\\fldinst DOCPROPERTY "Client Name"}'));
  assert.ok(rtf.includes("{\\*\\fldinst PAGE}"));
  assert.equal(text, `Before ${cache}Other After1opaque\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
  assert.ok(!rtf.includes("\\fldinst UNKNOWN"));
  assert.deepEqual(fieldGroups(rtf).map(field => inspect(field).text), [cache, "Other", "1"]);
});

it("closes custom fields between conditional fields and at paragraph end", async () => {
  const output = await convert(field('IF 1 < 2 "Yes" "No"', run("First"), true)
    + field('DOCPROPERTY "Client Name"', run("Middle"), false)
    + field('MERGEFIELD "Client Name"', run("Merge"), false)
    + field('IF 2 < 1 "Yes" "No"', run("Last"), false)
    + field('DOCPROPERTY "Client Name"', run("End"), true));
  const groups = fieldGroups(decode(output));
  assert.deepEqual(groups.map(group => inspect(group).text), ["First", "Middle", "Merge", "Last", "End"]);
  assert.ok(decode(groups[0]).includes('\\fldinst IF 1 < 2 "Yes" "No"'));
  assert.ok(!decode(groups[2]).includes("\\fldlock"));
  assert.ok(decode(groups[2]).includes('\\fldinst MERGEFIELD "Client Name"'));
  assert.ok(decode(groups[3]).includes('\\fldinst IF 2 < 1 "Yes" "No"'));
});

it("escapes RTF syntax and property quotes independently", async () => {
  const output = await convert(field('DOCPROPERTY "R&D {Name} \\"quoted\\" Ω"', run("Old {result} \\ Ω"), false), 'R&D {Name} "quoted" Ω');
  assert.ok(decode(output).includes(String.raw`{\*\fldinst DOCPROPERTY "R&D \{Name\} \\"quoted\\" \u937?"}`), decode(output));
  assert.equal(inspect(output).text, "Old {result} \\ Ω\n");
});

it("leaves malformed, unsupported and oversized custom instructions as cached text", async () => {
  const instructions = ['DOCPROPERTY', 'DOCPROPERTY ""', 'DOCPROPERTY "Unclosed', 'DOCPROPERTY "Name"extra', 'DOCPROPERTY Missing', 'DOCPROPERTY Client Name', 'DOCPROPERTY "Client Name" \\* Upper', 'DOCPROPERTY "Client Name"'.padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.ok(!decode(output).includes("\\fldinst"));
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length * 2) + "\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF custom field export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-custom-fields/text-body-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst DOCPROPERTY ")) {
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
