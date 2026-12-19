import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-mergefield/expected.json" with {type: "json"};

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
// Both input encodings yield the same RTF: basic SHA-256
// eb5aa36d9b6a996856cebc641225b4cdbdc9a47f87808b2e0ef71403283b01a6,
// quoted SHA-256 64815f013ddf5a589f4bb54f8a974b05ae905e190e7dca9eb3a6b67a6234bff2.
// Recorded fldinst: MERGEFIELD FamilyName / MERGEFIELD "Family Name";
// fldrslt: Ada Lovelace. Actual WASM DOCX rereads retain those instructions;
// editing only the column restores MERGEFIELD "Account Name" with the same cache.
// MERGEFORMAT is normalized away. No live oracle or database execution.
for (const reference of references) it(`retains editable body MERGEFIELD in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-mergefield/${reference.name}.docx`, import.meta.url)));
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
    assert.ok(rtf.includes(`{\\*\\fldinst MERGEFIELD "${reference.attributes["column-name"]}"}`), rtf);
    assert.equal(rtf.split("\\fldinst MERGEFIELD ").length - 1, 1);
    assert.ok(inspect(output).text.includes(`Decision: ${reference.cache} End.`));
    assert.deepEqual(fieldGroups(rtf).map(field => inspect(field).text), [reference.cache]);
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
for (const complex of [false, true]) it(`keeps one RTF field across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('MERGEFIELD "Family Name" \\* MERGEFORMAT', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('MERGEFIELD "Family Name"', run("Other"), complex) + run(" After")
    + field("PAGE", run("99"), false) + field("UNKNOWN", run("opaque"), false));
  const rtf = decode(output), {runs, text} = inspect(output);
  assert.equal(rtf.split("\\fldinst MERGEFIELD ").length - 1, 2);
  assert.ok(rtf.includes('{\\*\\fldinst MERGEFIELD "Family Name"}'));
  assert.ok(rtf.includes("{\\*\\fldinst PAGE}"));
  assert.equal(text, `Before ${cache}Other After1opaque\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
  assert.ok(!rtf.includes("\\fldinst UNKNOWN"));
  assert.deepEqual(fieldGroups(rtf).map(field => inspect(field).text), [cache, "Other", "1"]);
});

it("closes merge fields between conditional fields and at paragraph end", async () => {
  const output = await convert(field('IF 1 < 2 "Yes" "No"', run("First"), true)
    + field('MERGEFIELD Name', run("Middle"), false)
    + field('IF 2 < 1 "Yes" "No"', run("Last"), false)
    + field('MERGEFIELD Name', run("End"), true));
  const groups = fieldGroups(decode(output));
  assert.deepEqual(groups.map(group => inspect(group).text), ["First", "Middle", "Last", "End"]);
  assert.ok(decode(groups[0]).includes('\\fldinst IF 1 < 2 "Yes" "No"'));
  assert.ok(decode(groups[2]).includes('\\fldinst IF 2 < 1 "Yes" "No"'));
});

it("escapes RTF syntax and column quotes independently", async () => {
  const output = await convert(field('MERGEFIELD "R&D {Name} \\"quoted\\" Ω"', run("Old {result} \\ Ω"), false));
  assert.ok(decode(output).includes(String.raw`{\*\fldinst MERGEFIELD "R&D \{Name\} \\"quoted\\" \u937?"}`), decode(output));
  assert.equal(inspect(output).text, "Old {result} \\ Ω\n");
});

it("leaves malformed, unsupported and oversized merge instructions as cached text", async () => {
  const instructions = ['MERGEFIELD', 'MERGEFIELD ""', 'MERGEFIELD "Unclosed', 'MERGEFIELD "Name"extra', 'MERGEFIELD Name extra', 'MERGEFIELD Name \\* Upper', 'MERGEFIELD Name'.padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.ok(!decode(output).includes("\\fldinst"));
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length * 2) + "\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF merge export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-mergefield/quoted-body-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst MERGEFIELD ")) {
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
