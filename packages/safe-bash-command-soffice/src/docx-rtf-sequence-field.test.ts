import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-sequence-field/expected.json" with {type: "json"};
import mergeformats from "./fixtures/docx-sequence-mergeformat/rtf.json" with {type: "json"};
import arabic from "./fixtures/docx-sequence-arabic/rtf.json" with {type: "json"};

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
// Actual RTF reopens as 1/1/2 (Figure/Table/Figure) or I/ii/C (same-name formats).
// Editing only the first Figure instruction to restart at 5 reopens as 5/1/6,
// with caches still 77/88/99. Writer drops authored restart/repeat switches.
// Explanatory source d1c9e0e: DomainMapper_Impl.cxx 8197–8248 retains named
// masters and per-field formats; expfld.cxx 894–932 formats evaluated values.
// No live oracle; reference fields below are excerpts of actual RTF bytes.
// Arabic and arabic recordings use this same build: PDF evaluates 1/1/2;
// ODT keeps named formulas and caches; RTF normalizes the switch to ARABIC.
// MERGEFORMAT recordings use the same WASM build: the first numeric switch wins.
// MERGEFORMAT before ROMAN defaults to Arabic; ROMAN before MERGEFORMAT stays I.
// Explanatory DomainMapper_Impl.cxx 5221–5295 and 8197–8248 at d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1
// is source context, not exact-build attestation. No live oracle is invoked.
for (const reference of [...references, ...arabic, ...mergeformats]) it(`retains editable body SEQ in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${reference.input}`, import.meta.url)));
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
    assert.deepEqual(fields.map(field => inspect(field).text), ["77", "88", "99"]);
    assert.ok(fields.every(field => !decode(field).includes("\\fldlock")));
    for (const field of fields) assert.ok(inspect(field).runs.every(run => run.size === 12));
    for (const caption of ["Caption 1: 77 End.", "Caption 2: 88 End.", "Caption 3: 99 End.", "Body page two."])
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
for (const complex of [false, true]) it(`keeps one sequence field across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('SEQ Figure \\* ROMAN', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('SEQ Figure \\* roman', run("88"), complex) + field('SEQ Figure \\* ALPHABETIC', run("99"), complex)
    + run(" After") + field('MERGEFIELD Name', run("Merge"), false) + field('IF 1 < 2 "Yes" "No"', run("Conditional"), true)
    + field("PAGE", run("99"), false));
  const rtf = decode(output), {runs, text} = inspect(output);
  const fields = fieldGroups(rtf);
  assert.deepEqual(fields.map(field => inspect(field).text), [cache, "88", "99", "Merge", "Conditional", "1"]);
  for (const [index, format] of ["ROMAN", "roman", "ALPHABETIC"].entries())
    assert.ok(decode(fields[index]).includes(`{\\*\\fldinst SEQ Figure \\\\* ${format}}`));
  assert.equal(text, `Before ${cache}8899 AfterMergeConditional1\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
});

for (const complex of [false, true]) it(`leaves unsupported sequences and malformed AUTONUM aliases as cached RTF text (${complex})`, async () => {
  const instructions = ['SEQ', 'SEQ Figure \\* Roman', 'SEQ Figure \\s 1', 'SEQ Figure'.padEnd(257), 'AUTONUM extra', 'AUTONUMLGL extra', 'AUTONUMOUT extra'];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"), complex)).join(""));
  assert.equal(fieldGroups(decode(output)).length, 0);
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length) + "\n");
});

for (const fixture of ["docx-sequence-arabic/arabic-case-complex", "docx-odt-sequence-format/roman-body-complex", "docx-sequence-mergeformat/roman-before-merge"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF sequence export atomic and releases scratch storage (${mode}, ${fixture})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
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

for (const complex of [false, true]) it(`keeps MERGEFORMAT switch order and one counter across adjacent fields (${complex})`, async () => {
  const instructions = ['SEQ Figure \\* MERGEFORMAT', 'SEQ Table \\* ARABIC \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* ROMAN', 'SEQ Figure \\* ROMAN \\* MERGEFORMAT', 'SEQ Figure \\* ARABIC', 'SEQ Table \\* Arabic \\* MERGEFORMAT', 'SEQ Figure \\* MERGEFORMAT \\* arabic'];
  const body = instructions.map(instruction => field(instruction.padEnd(256), run("77") + run("88"), complex) + run(" ")).join("");
  const fields = fieldGroups(decode(await convert(body)));
  assert.deepEqual(fields.map(field => inspect(field).text), instructions.map(() => "7788"));
  assert.deepEqual(fields.map(field => decode(field).split("\\fldinst ")[1]!.split("}")[0]), ["SEQ Figure \\\\* ARABIC", "SEQ Table \\\\* ARABIC", "SEQ Figure \\\\* ARABIC", "SEQ Figure \\\\* ROMAN", "SEQ Figure \\\\* ARABIC", "SEQ Table \\\\* ARABIC", "SEQ Figure \\\\* ARABIC"]);
});
