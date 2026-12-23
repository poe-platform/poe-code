import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-noteref.json" with {type: "json"};
import storyReferences from "./fixtures/docx-odt-story-noteref/rtf-reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(complex: boolean, cache = run("77"), instruction = "NOTEREF NoteOne \\h") {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + escape(instruction.slice(0, 4)) + '</w:instrText></w:r><w:r><w:instrText>' + escape(instruction.slice(4)) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(kind: string, content: string, story = "body") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Original note")}<w:bookmarkStart w:id="42" w:name="NoteOne"/><w:r><w:${kind}Reference w:id="1"/></w:r><w:bookmarkEnd w:id="42"/>${run(" follows.")}</w:p><w:p>${story === "body" ? content : ""}</w:p><w:p>${run("Final body paragraph.")}</w:p>${story === "body" ? "" : `<w:sectPr><w:${story}Reference w:type="default" r:id="story"/></w:sectPr>`}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="note" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>${story === "body" ? "" : `<Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story}" Target="story.xml"/>`}</Relationships>`),
    ...(story === "body" ? {} : {"word/story.xml": encode(`<w:${story === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${story === "header" ? "hdr" : "ftr"}>`)}),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run(`${kind.toUpperCase()} MARKER`)}</w:p></w:${kind}></w:${kind}s>`)
  });
}
function inspect(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length, false, "docx"), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  const notes: {kind: string; text: string}[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") runs.push(event);
    else if (event.kind === "footnote-start") notes.push({kind: event.noteKind, text: ""});
    else if (event.kind === "footnote-text") notes.at(-1)!.text += event.value;
    step = parser.next(value);
  }
  return {runs, notes, text: runs.map(run => run.value).join("")};
}
function fields(rtf: string, destination = "field") {
  const groups: string[] = [], starts: number[] = [];
  for (let at = 0; at < rtf.length; at++) {
    if (rtf[at] === "\\") {at++; continue;}
    if (rtf[at] === "{") starts.push(at);
    else if (rtf[at] === "}") {
      const start = starts.pop();
      assert.notEqual(start, undefined);
      const group = rtf.slice(start, at + 1);
      if (group.startsWith(`{\\${destination}`)) groups.push(group);
    }
  }
  assert.equal(starts.length, 0);
  return groups;
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.rtf")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// RTF and its reference DOCX reread keep NOTEREF with cached 77 even for a
// missing target. This is editable field preservation, not target evaluation.
for (const reference of references) it(`preserves the recorded body NOTEREF (${reference.name})`, async () => {
  const instruction = `NOTEREF ${reference.target} \\h`;
  const output = await convert(source(reference.kind, run("See note ") + field(reference.complex, run("77"), instruction) + run(" here.")));
  const groups = fields(decode(output));
  assert.equal(groups.length, 1);
  assert.ok(groups[0]!.includes(`{\\*\\fldinst ${instruction.replaceAll("\\", "\\\\")}}`));
  assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, inspect(encode(`{\\rtf1${reference.field}}`)).text);
  assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, "77");
  assert.ok(!groups[0]!.includes("\\fldlock"));
  const result = inspect(output);
  assert.ok(result.text.includes("See note 77 here."), result.text);
  assert.ok(result.text.includes("Original note") && result.text.includes(" follows.") && result.text.trimEnd().endsWith("Final body paragraph."), result.text);
  assert.deepEqual(result.notes, [{kind: reference.kind, text: `${reference.kind.toUpperCase()} MARKER`}]);
  assert.equal(decode(output).split("\\chftn").length - 1, 2);
});

// The same reference build emits NOTEREF in default/first stories. Its DOCX
// reread restores the instruction in those stories; their global count varies.
for (const reference of storyReferences) it(`preserves recorded story NOTEREF through the public command (${reference.name})`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-noteref/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output);
  const stories = fields(rtf, reference.story);
  assert.ok(stories.length > 0);
  let body = rtf;
  for (const story of stories) {
    const groups = fields(story);
    assert.equal(groups.length, 1);
    assert.ok(groups[0]!.includes(String.raw`{\*\fldinst NOTEREF NoteOne \\h}`));
    assert.ok(!groups[0]!.includes("\\fldlock"));
    assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, inspect(encode(`{\\rtf1${reference.field}}`)).text);
    assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, "77");
    assert.equal(inspect(encode(`{\\rtf1${story}}`)).text.trimEnd(), reference.text);
    body = body.replace(story, "");
  }
  assert.deepEqual(fields(body), []);
  const content = inspect(encode(body));
  assert.ok(content.text.includes("Original note") && content.text.includes(" follows.") && content.text.trimEnd().endsWith("Final body paragraph."), content.text);
  assert.ok(!content.text.includes("See note"));
  assert.deepEqual(content.notes, [{kind: reference.kind, text: `${reference.kind.toUpperCase()} MARKER`}]);
  assert.equal(rtf.split("\\chftn").length - 1, 2);
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["source.rtf"]);
});

for (const story of ["body", "header", "footer"]) for (const complex of [false, true])
it(`preserves NOTEREF boundaries, switches and styled caches (${story}, ${complex})`, async () => {
  const instruction = 'NOTEREF "Note{Ω}" \\h \\p \\f \\* MERGEFORMAT';
  const output = await convert(source("footnote", field(complex, "") + run("Before ")
    + field(complex, run("7", "<w:b/>") + run("7", "<w:i/>"), instruction)
    + field(complex, run("Other"), "NOTEREF Missing \\h") + run(" After") + field(complex, ""), story));
  const destination = story === "body" ? decode(output) : fields(decode(output), story)[0]!;
  const groups = fields(destination);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map(group => inspect(encode(`{\\rtf1${group}}`)).text), ["", "77", "Other", ""]);
  assert.ok(groups[1]!.includes(String.raw`{\*\fldinst NOTEREF "Note\{\u937?\}" \\h \\p \\f \\* MERGEFORMAT}`));
  assert.ok(groups[2]!.includes(String.raw`{\*\fldinst NOTEREF Missing \\h}`));
  const result = inspect(output);
  assert.ok(result.text.includes("Before 77Other After"));
  assert.equal(result.runs.filter(run => run.bold).map(run => run.value).join(""), "7");
  assert.equal(result.runs.filter(run => run.italic).map(run => run.value).join(""), "7");
});

it("keeps PAGE and NUMPAGES fields live and unknown instructions opaque", async () => {
  const output = await convert(source("footnote", field(true) + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES")
    + field(false, run("Unknown"), "NOTEREFOTHER NoteOne") + field(true, run("Long"), "NOTEREF NoteOne".padEnd(257))));
  const groups = fields(decode(output));
  assert.equal(groups.length, 3);
  assert.ok(groups[0]!.includes("\\fldinst NOTEREF"));
  assert.ok(groups[1]!.includes("\\fldinst PAGE"));
  assert.ok(groups[2]!.includes("\\fldinst NUMPAGES"));
  assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, "77");
  assert.ok(inspect(output).text.includes("UnknownLong"));
});

for (const story of ["header", "footer"]) it(`keeps missing NOTEREF targets cached beside live pagination in the ${story}`, async () => {
  const output = await convert(source("endnote", run("Before ") + field(true, run("77"), "NOTEREF Missing \\h")
    + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES") + run(" After"), story));
  const destination = fields(decode(output), story)[0]!, groups = fields(destination);
  assert.equal(groups.length, 3);
  assert.ok(groups[0]!.includes(String.raw`{\*\fldinst NOTEREF Missing \\h}`));
  assert.ok(groups[1]!.includes("\\fldinst PAGE"));
  assert.ok(groups[2]!.includes("\\fldinst NUMPAGES"));
  assert.equal(inspect(encode(`{\\rtf1${destination}}`)).text.trimEnd(), "Before 7711 After");
});

it("rejects unsupported, oversized and malformed story fields without publishing RTF", async () => {
  for (const content of [
    field(false, run("77"), "NOTEREFOTHER NoteOne"),
    field(true, run("77"), "NOTEREF NoteOne".padEnd(257)),
    field(false, field(true)),
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>NOTEREF NoteOne</w:instrText></w:r>',
    field(true, run("x".repeat(20000)))
  ]) {
    const input = source("footnote", content, "header"), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("header/footer"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

it("preserves body NOTEREF through the public command route", async t => {
  const fs = createMemoryFuseFileSystem(), input = source("endnote", field(true, run("77"), "NOTEREF Missing \\h"));
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const groups = fields(decode(await readFuseFile(fs, "/output/source.rtf")));
  assert.equal(groups.length, 1);
  assert.ok(groups[0]!.includes(String.raw`{\*\fldinst NOTEREF Missing \\h}`));
  assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, "77");
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
});

it("streams large Unicode NOTEREF caches without evaluating them", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const cache = "x".repeat(16383) + "🚀 & {answer}\\ end";
  for (const complex of [false, true]) {
    const output = await convert(source("footnote", field(complex, run(cache))));
    const groups = fields(decode(output));
    assert.equal(groups.length, 1);
    assert.equal(inspect(encode(`{\\rtf1${groups[0]}}`)).text, cache);
  }
});

for (const story of ["body", "footer"]) for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NOTEREF output bounded and atomic (${story}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = source("footnote", field(true), story), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = (await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst NOTEREF")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.rtf", saved);
  const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem, signal: controller.signal,
    ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
    stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
  if (mode === "storage failure" || mode === "output limit") {
    assert.equal((await pending).exitCode, 1);
    assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
  } else await assert.rejects(pending, error => error === failure);
  assert.ok(reached);
  assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
  assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
});
