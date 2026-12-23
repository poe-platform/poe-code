import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
type Story = "body" | "header" | "footer";
function field(complex: boolean, cache = run("77"), instruction = " SECTION ") {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + escape(instruction.slice(0, 4)) + '</w:instrText></w:r><w:r><w:instrText>' + escape(instruction.slice(4)) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function source(kind: Story, content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${content}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${kind === "body" ? paragraph : '<w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:' + kind + 'Reference w:type="default" r:id="story"/></w:sectPr>'}</w:body></w:document>`),
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
      "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${paragraph}</w:${kind === "header" ? "hdr" : "ftr"}>`)
    })
  });
}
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

// Recorded converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 exports SECTION
// with cached 77 in all three stories. WASM RTF-to-DOCX restores SECTION.
function fields(rtf: string) {
  const groups: string[] = [], starts: number[] = [];
  for (let at = 0; at < rtf.length; at++) {
    if (rtf[at] === "\\") {at++; continue;}
    if (rtf[at] === "{") starts.push(at);
    else if (rtf[at] === "}") {
      const start = starts.pop();
      assert.notEqual(start, undefined);
      const group = rtf.slice(start, at + 1);
      if (group.startsWith("{\\field")) groups.push(group);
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
for (const kind of ["body", "header", "footer"] as const) for (const complex of [false, true])
it(`preserves RTF SECTION identity, boundaries and cache styles in ${kind} (${complex})`, async () => {
  const input = source(kind, field(complex, "") + run("Before ")
    + field(complex, run("7", "<w:b/>") + run("7", "<w:i/>"))
    + field(complex, run("Other")) + run(" After") + field(complex, ""));
  const output = await convert(input), rtf = decode(output), groups = fields(rtf);
  assert.equal(groups.length, 4, rtf);
  for (const group of groups) assert.ok(group.includes("{\\*\\fldinst SECTION}{\\fldrslt "), group);
  assert.deepEqual(groups.map(group => inspect(encode(`{\\rtf1${group}}`)).map(run => run.value).join("")), ["", "77", "Other", ""]);
  const runs = inspect(output).filter(run => run.story === kind);
  assert.equal(runs.map(run => run.value).join("").trimEnd(), "Before 77Other After");
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), "7");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), "7");
});
for (const route of ["file", "command"] as const) it(`retains SECTION through the public RTF ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source("header", field(true));
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/source.rtf");
    assert.ok(decode(output).includes("{\\*\\fldinst SECTION}"));
    assert.equal(inspect(output).filter(run => run.story === "header").map(run => run.value).join("").trimEnd(), "77");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});
it("streams Unicode SECTION caches and preserves empty paragraphs", async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  for (const complex of [false, true]) {
    const empty = fields(decode(await convert(source("body", field(complex, "")))));
    assert.equal(empty.length, 1);
    assert.ok(empty[0]!.includes("{\\*\\fldinst SECTION}"));
    const cache = "x".repeat(16383) + "🚀 & {answer}\\ end";
    const output = await convert(source("body", run("Before ") + field(complex, run(cache)) + run(" After")));
    assert.equal(fields(decode(output)).length, 1);
    assert.equal(inspect(output).map(run => run.value).join("").trimEnd(), `Before ${cache} After`);
  }
});
it("preserves SECTION switches and neighboring PAGE/NUMPAGES fields", async () => {
  for (const kind of ["body", "header", "footer"] as const) {
    const output = await convert(source(kind, field(true, run("77"), 'SECTION \\* MERGEFORMAT')
      + field(false, run("99"), "PAGE") + field(true, run("99"), "NUMPAGES")));
    const groups = fields(decode(output));
    assert.equal(groups.length, 3);
    assert.ok(groups[0]!.includes(String.raw`{\*\fldinst SECTION \\* MERGEFORMAT}`));
    assert.ok(groups[1]!.includes("{\\*\\fldinst PAGE}"));
    assert.ok(groups[2]!.includes("{\\*\\fldinst NUMPAGES}"));
    assert.equal(inspect(output).filter(run => run.story === kind).map(run => run.value).join("").trimEnd(), kind === "body" ? "771" : "7711");
  }
});
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF SECTION export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("body", field(true, run("x".repeat(16383) + "🚀 & <answer>"))), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst SECTION")) {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
