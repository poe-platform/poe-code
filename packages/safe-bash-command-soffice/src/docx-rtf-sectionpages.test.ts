import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-sectionpages/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function inspect(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: (Extract<RtfTextStep, {kind: "text"}> & {story: string})[] = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") runs.push({...event, story});
    step = parser.next(value);
  }
  return runs;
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

// Recorded LibreOfficeDev 24.8.8.0.0 Emscripten / converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0: RTF keeps SECTIONPAGES
// and cached 77 in each story. Independent WASM DOCX rereads retain the
// instruction, and PDF rereads display 77 without evaluating a section count.
for (const reference of references) it(`retains recorded RTF SECTIONPAGES (${reference.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-sectionpages/${reference.name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output), fields = fieldGroups(rtf);
    assert.equal(fields.length, 1);
    assert.ok(decode(fields[0]).includes("SECTIONPAGES}"), rtf);
    assert.equal(inspect(fields[0]!).map(run => run.value).join(""), "77");
    assert.equal(inspect(output).filter(run => run.story === reference.kind).map(run => run.value).join("").trimEnd(), "Before SECTIONPAGES: 77 After.");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(content: string, kind = "body") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${kind === "body" ? content : run("Body")}</w:p>${kind === "body" ? "" : `<w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
      "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
    })
  });
}
for (const kind of ["body", "header", "footer"]) for (const complex of [false, true])
it(`keeps SECTIONPAGES instructions, boundaries and styles (${kind}, ${complex})`, async () => {
  const instruction = ' SECTIONPAGES \\* MERGEFORMAT ';
  const input = source(run("Before ") + field(instruction, run("7", '<w:b/><w:color w:val="CC0000"/>') + run("7", "<w:i/>"), complex)
    + field("SECTIONPAGES", "", complex) + field("SECTIONPAGES", run("88"), complex) + run(" After")
    + field("PAGE", run("99"), false) + field("NUMPAGES", run("99"), true), kind);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.rtf")!, rtf = decode(output), fields = fieldGroups(rtf), runs = inspect(output).filter(run => run.story === kind);
  assert.equal(fields.length, 5);
  assert.ok(decode(fields[0]).includes(String.raw`{\*\fldinst  SECTIONPAGES \\* MERGEFORMAT }`));
  const tables = rtf.slice(0, rtf.indexOf("\\sectd"));
  assert.deepEqual(fields.slice(0, 3).map(bytes => inspect(encode(tables + decode(bytes) + "}")).map(run => run.value).join("")), ["77", "", "88"]);
  assert.ok(decode(fields[3]).includes("\\fldinst PAGE}"));
  assert.ok(decode(fields[4]).includes("\\fldinst NUMPAGES}"));
  assert.equal(runs.map(run => run.value).join("").trimEnd(), `Before 7788 After1${kind === "body" ? "" : "1"}`);
  assert.equal(runs.filter(run => run.bold && run.color === 0xcc0000).map(run => run.value).join(""), "7");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), "7");
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`retains an empty SECTIONPAGES paragraph (${complex})`, async () => {
  const files = new Map([["/source.docx", source(field("SECTIONPAGES", "", complex))]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fields = fieldGroups(decode(files.get("/source.rtf")));
  assert.equal(fields.length, 1);
  assert.equal(inspect(fields[0]!).length, 0);
});

it("streams and escapes SECTIONPAGES instructions and caches through the file SDK", async () => {
  const cache = "x".repeat(16383) + "🚀 {77} \\ cache";
  const input = source(field('sectionpages \\* "{Ω}"', run(cache), true));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/source.rtf"), fields = fieldGroups(decode(output));
    assert.equal(fields.length, 1);
    assert.ok(decode(fields[0]).includes(String.raw`{\*\fldinst sectionpages \\* "\{\u937?\}"}`));
    assert.equal(inspect(fields[0]!).map(run => run.value).join(""), cache);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF SECTIONPAGES export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(field("SECTIONPAGES", run("77"), true), "footer");
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst SECTIONPAGES")) {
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
