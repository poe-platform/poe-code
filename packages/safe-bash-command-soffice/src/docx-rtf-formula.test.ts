import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-body-formula/rtf.json" with {type: "json"};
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
// Actual RTF-to-DOCX rereads restore these instructions; RTF-to-PDF keeps 77.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// ww8atr.cxx SwFieldIds::Table exports " =" + trimmed GetFieldName(), and
// RtfAttributeOutput::WriteField_Impl writes the instruction and expanded cache.
// This source explains the recordings; it is not independent build attestation.
// No live oracle, table-relative formulas, or numeric switches are exercised.
for (const reference of references) it(`exports editable arithmetic RTF with its stale cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-formula/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/source.rtf"), rtf = decode(output), fields = fieldGroups(rtf);
    assert.equal(fields.length, 1);
    const instruction = decode(fields[0]).split("\\fldinst ")[1]!.split("}")[0]!.trim();
    assert.equal(instruction, reference.rereadInstruction);
    assert.ok(reference.field.includes(instruction));
    assert.equal(inspect(fields[0]!).text, inspect(encode(reference.field)).text);
    assert.equal(inspect(fields[0]!).text, "77");
    assert.ok(inspect(fields[0]!).runs.every(run => run.size === 12));
    assert.ok(rtf.includes("\\fnil Arial;"));
    assert.ok(!decode(fields[0]).includes("\\fldlock"));
    for (const page of reference.rereadPages) assert.ok(inspect(output).text.includes(page));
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
for (const complex of [false, true]) it(`keeps formula identity across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "7".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field("= (2 + 3) * 4", run(cache.slice(0, 100), '<w:b/><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>') + run(cache.slice(100), "<w:i/>"), complex)
    + field("= 2 + 3", run("77"), complex) + field("= 2 + 3", run("88"), complex)
    + run(" After") + field('MERGEFIELD Name', run("Merge"), false)
    + field('IF 1 < 2 "Yes" "No"', run("Conditional"), true) + field("PAGE", run("99"), false));
  const fields = fieldGroups(decode(output)), {runs, text} = inspect(output);
  assert.deepEqual(fields.map(field => inspect(field).text), [cache, "77", "88", "Merge", "Conditional", "1"]);
  assert.deepEqual(fields.slice(0, 3).map(field => decode(field).split("\\fldinst ")[1]!.split("}")[0]), ["=(2 + 3) * 4", "=2 + 3", "=2 + 3"]);
  assert.equal(text, `Before ${cache}7788 AfterMergeConditional1\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.ok(runs.filter(run => run.bold).every(run => run.size === 18 && run.font !== 0));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
});

it("keeps unsupported arithmetic instructions as opaque cached RTF text", async () => {
  const instructions = ["= SUM(ABOVE)", "= A1 + B1", '= 2/ \\# "0.00"', "= (2 + 3", "= 2 +", "= 2 + 3".padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("77"), true)).join(""));
  assert.equal(fieldGroups(decode(output)).length, 0);
  assert.equal(inspect(output).text, "77".repeat(instructions.length) + "\n");
});

for (const complex of [false, true]) it(`retains translated comparison identity through the shared RTF formula path (${complex})`, async () => {
  const output = await convert(field("= 2<=3", run("77"), complex));
  const fields = fieldGroups(decode(output));
  assert.equal(fields.length, 1);
  // The shared parsed identity uses Writer operators, as in actual ODT-to-DOCX rereads.
  assert.equal(decode(fields[0]).split("\\fldinst ")[1]!.split("}")[0], "=2 LEQ 3");
  assert.equal(inspect(fields[0]!).text, "77");
});

// Shared parser qualification only: the number-switch recordings contain no
// direct RTF output. The formula identity and stale presentation must survive.
for (const complex of [false, true]) it(`exports the parsed identity after ignoring a number switch (${complex})`, async () => {
  const output = await convert(run("Before ") + field('= 2 / 3 \\# "0.00"', run("77"), complex) +
    field('= 2 + 3 \\# "$0.00"', run("77"), complex) + run(" After"));
  const fields = fieldGroups(decode(output));
  assert.deepEqual(fields.map(field => decode(field).split("\\fldinst ")[1]!.split("}")[0]), ["=2 / 3", "=2 + 3"]);
  assert.deepEqual(fields.map(field => inspect(field).text), ["77", "77"]);
  assert.equal(inspect(output).text, "Before 7777 After\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF formula export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-formula/precedence-body-complex.docx`, import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst =")) {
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
