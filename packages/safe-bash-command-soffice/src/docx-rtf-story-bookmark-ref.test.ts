import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-story-bookmark-ref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-bookmark-ref/${name}.docx`, import.meta.url)));
function groups(rtf: string, control: string) {
  const result: string[] = [];
  let start = rtf.indexOf(`{\\${control}`);
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0, "RTF group must close");
    result.push(rtf.slice(start, end));
    start = rtf.indexOf(`{\\${control}`, end);
  }
  return result;
}
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const text = {body: "", header: "", footer: ""}, fields: {story: string; target: string}[] = [];
  let story: keyof typeof text = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") text[story] += event.value;
    else if (event.kind === "document-field" && event.field.name === "bookmark-ref") fields.push({story, target: event.field.target});
    step = parser.next(value);
  }
  return {text, fields};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// RTF retains the cache and an unlocked REF; recorded rereads resolve Target
// phrase, then Revised phrase after editing only the body bookmark text.
for (const expected of references) it(`preserves the recorded live RTF story reference: ${expected.name}`, async t => {
  const input = fixture(expected.name), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  await writeFuseFile(fs, "/input.docx", input);
  let diagnostic = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
  assert.equal(result.exitCode, 0, diagnostic);
  const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output), actual = inspect(output);
  const stories = groups(rtf, expected.story + " ");
  assert.equal(stories.length, 1);
  const fields = groups(stories[0]!, "field");
  assert.equal(groups(rtf, "field").length, 1, "REF stays only in its story");
  assert.deepEqual(fields.map(field => inspect(encode(field)).fields), [[{story: "body", target: expected.target}]]);
  assert.deepEqual(fields.map(field => inspect(encode(field)).text.body), [expected.cache]);
  assert.equal(actual.text[expected.story as "header" | "footer"].trim(), "Reference: Old reference End.");
  assert.equal(actual.text.body.trim(), "Body page 1.\nBefore target Target phrase after target.");
  assert.equal(inspect(encode("{\\rtf1 " + expected.field + "}")).text.body, expected.cache);
  assert.equal(rtf.split(`{\\*\\fldinst REF ${expected.target} \\\\h}`).length - 1, 1);
  assert.ok(!rtf.includes("\\fldlock"));
  assert.ok(rtf.includes("{\\*\\bkmkstart Topic}"));
  assert.ok(rtf.includes("{\\*\\bkmkend Topic}"));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(cache)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${run(cache)}</w:fldSimple>`;
}
function document(story: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${story}</w:p></w:hdr>`)
  });
}

for (const complex of [false, true]) it(`keeps escaped, adjacent and empty REF fields separate from PAGE and string assignments (${complex})`, async () => {
  const cache = "Old {reference} \\ é🚀";
  const output = await convert(document(run("Before ") + field('REF "A&Ω{topic}" \\* MERGEFORMAT', cache, complex)
    + field("REF Empty", "", complex) + field("REF Other", "Second", complex)
    + field('SET Variable "Assigned"', "", complex) + field("REF Variable", "Saved", complex)
    + field("PAGE", "1", complex) + run(" After")));
  const actual = inspect(output);
  const fields = groups(groups(decode(output), "header ")[0]!, "field");
  assert.deepEqual(fields.flatMap(field => inspect(encode(field)).fields.map(field => field.target)), ["A&Ω{topic}", "Empty", "Other"]);
  assert.deepEqual(fields.slice(0, 3).map(field => inspect(encode(field)).text.body), [cache, "", "Second"]);
  assert.equal(actual.text.header.trim(), "Before " + cache + "SecondAssigned1 After");
  assert.ok(decode(output).includes("\\fldinst PAGE"));
  assert.equal(actual.text.body.trim(), "Body");
});

it("rejects malformed and oversized story REF fields without replacing output", async () => {
  for (const instruction of ["REF", 'REF "Topic', "REF Topic extra", "REF Topic \\x", "REF Topic".padEnd(257)]) {
    const input = document(field(instruction, "Cache", true)), saved = encode("previous RTF");
    const files = new Map([["/input.docx", input], ["/input.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    assert.deepEqual(files.get("/input.rtf"), saved);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story REF output atomic and releases storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = fixture("header-ref-complex-target-later"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = (await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst REF")) {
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
  await writeFuseFile(backing, "/input.docx", input);
  await writeFuseFile(backing, "/input.rtf", saved);
  const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem, signal: controller.signal,
    ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
    stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
  if (mode === "storage failure" || mode === "output limit") {
    assert.equal((await pending).exitCode, 1);
    assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
  } else await assert.rejects(pending, error => error === failure);
  assert.ok(reached);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
