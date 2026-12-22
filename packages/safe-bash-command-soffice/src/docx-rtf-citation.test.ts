import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-citation/rtf.json" with {type: "json"};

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

function fieldGroups(rtf: string, destination = "field") {
  const fields: Uint8Array[] = [];
  let start = rtf.indexOf(`{\\${destination}`);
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
    start = rtf.indexOf(`{\\${destination}`, end);
  }
  return fields;
}

// Recorded converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8 Emscripten (source identifier d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1).
// These are actual WASM-exported DOCX inputs and RTF field excerpts. The stale
// ODT cache produces the same DOCX bytes as book.docx. RTF preserves the cached
// titles, unlike ODT-origin RTF's bracketed identifiers. WASM DOCX/PDF rereads
// retain both identities and Arial 12pt / #222222 at the original positions.
for (const reference of references) it(`retains DOCX citations and field context in RTF: ${reference.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-citation/${reference.file}`, import.meta.url)));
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
    assert.deepEqual(fields.map(field => inspect(encode(rtf.slice(0, rtf.indexOf("\\sectd")) + decode(field) + "}")).text), reference.fields.map(field => inspect(encode(field)).text));
    const expected = reference.file === "plain.docx" ? "BEFORE [Ada2020] AFTER."
      : reference.file === "two-citations.docx" ? "BEFORE Analytical Notes and Compiler Notes AFTER." : "BEFORE Analytical Notes AFTER.";
    assert.equal(inspect(output).text, expected + "\nBODY SECOND.\n");
    // Writer's importer captures citation formatting before entering fldrslt.
    // A marker at that boundary checks the context, not only nested result runs.
    const boundary = inspect(encode(rtf.replaceAll("{\\*\\fldinst", "X{\\*\\fldinst"))).runs.filter(run => run.value === "X");
    assert.equal(boundary.length, fields.length);
    if (fields.length) {
      // Citation import inserts the field using its paragraph style. Direct
      // fldinst/fldrslt formatting alone loses color in the recorded importer.
      const paragraph = fieldGroups(rtf, "s1")[0]!;
      const context = inspect(encode(rtf.slice(0, rtf.indexOf("\\sectd")) + decode(paragraph).replace("Paragraph1;", "X") + "}"));
      assert.equal(context.runs.find(run => run.value === "X")?.color, 0x222222);
    }
    for (const run of [...inspect(output).runs.filter(run => run.value.trim()), ...boundary]) {
      assert.equal(run.size, 12);
      assert.equal(run.color, 0x222222);
      assert.ok(rtf.includes(`{\\f${run.font}\\fnil Arial;}`));
      assert.equal(run.autoKerning, false);
    }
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
for (const complex of [false, true]) it(`retains separate citations across styled cache chunks (${complex})`, async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('CITATION "Ada2020" \\l 1033', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('CITATION "Ada2020"', run("Other"), complex) + run(" After")
    + field("PAGE", run("99"), false) + field("UNKNOWN", run("opaque"), false));
  const rtf = decode(output), {runs, text} = inspect(output);
  assert.deepEqual(fieldGroups(rtf).map(field => inspect(field).text), [cache, "Other", "1"]);
  assert.ok(rtf.includes('{\\*\\fldinst CITATION "Ada2020" \\\\l 1033}'));
  assert.equal(text, `Before ${cache}Other After1opaque\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
});

it("escapes citation instructions and cached text as RTF", async () => {
  const output = await convert(field('CITATION "R&D {Name} Ω"', run("Old {result} \\ Ω"), false));
  assert.ok(decode(output).includes(String.raw`{\*\fldinst CITATION "R&D \{Name\} \u937?"}`));
  assert.equal(inspect(output).text, "Old {result} \\ Ω\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF citation export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-citation/book.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst  CITATION ")) {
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
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
