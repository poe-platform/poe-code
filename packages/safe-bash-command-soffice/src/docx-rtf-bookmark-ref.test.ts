import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-bookmark-ref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-bookmark-ref/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  const fields: Extract<RtfTextStep, {kind: "document-field"}>["field"][] = [];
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
    else if (event.kind === "document-field") fields.push(event.field);
    step = parser.next(value);
  }
  return {runs, fields, text: runs.map(run => run.value).join("")};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Editable RTF keeps the old result and an unlocked REF with the hyperlink switch.
// Recorded WASM rereads resolve Target phrase, then Revised phrase after editing
// only the bookmark text. Export must keep the cache, not evaluate the target.
for (const reference of references) it(`exports the recorded live body REF (${reference.name})`, async t => {
  const input = fixture(reference.name), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
  assert.equal(rtf.split(`{\\*\\fldinst REF ${reference.target} \\\\h}`).length - 1, 1, rtf);
  assert.ok(!rtf.includes("\\fldlock"));
  assert.equal(inspect(encode("{\\rtf1 " + reference.field + "}")).text, reference.cache);
  assert.deepEqual(inspect(output).fields.map(field => field.name === "bookmark-ref" && field.target), [reference.target]);
  const paragraphs = ["Reference: Old reference End.", "Before target Target phrase after target."];
  if (reference.name.endsWith("target-first")) paragraphs.reverse();
  assert.equal(inspect(output).text.trim(), paragraphs.join("\n"));
  assert.ok(rtf.includes("{\\*\\bkmkstart Topic}"));
  assert.ok(rtf.includes("{\\*\\bkmkend Topic}"));
  const files = new Map([["/input.rtf", output]]);
  const reread = await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), [`REF ${reference.target} \\h`]);
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), paragraphs.join(""));
  assert.ok(nodes.some(node => node.localName === "bookmarkStart" && node.attributes.some(attr => attr.localName === "name" && attr.value === "Topic")));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
for (const complex of [false, true]) it(`retains adjacent, empty and escaped REF caches and their formatting (${complex})`, async t => {
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const cache = run("Old {reference} \\ " + "é🚀".repeat(3000), "<w:b/>") + run("Tail", '<w:i/><w:color w:val="0000FF"/>');
  const output = await convert(document(run("Before ") + field('REF "A&Ω{topic}" \\* MERGEFORMAT', cache, complex)
    + field("REF Empty", "", complex) + field("REF Other", run("Second"), complex) + run(" After")));
  const control = await convert(document(run("Before ") + cache + run("Second") + run(" After")));
  const actual = inspect(output), expected = inspect(control);
  assert.equal(actual.text, expected.text, "REF export preserves the same visible cache as plain text");
  assert.deepEqual(actual.runs.map(run => [run.value, !!run.bold, !!run.italic, run.color]), expected.runs.map(run => [run.value, !!run.bold, !!run.italic, run.color]));
  assert.equal(decode(output).split("\\fldinst REF ").length - 1, 3, JSON.stringify(actual.fields));
  assert.ok(decode(output).includes(String.raw`{\*\fldinst REF A&\u937?\{topic\} \\h}`));
  assert.deepEqual(actual.fields.map(field => field.name === "bookmark-ref" && field.target), ["A&Ω{topic}", "Empty", "Other"]);
  const empty = await convert(document(field("REF Empty", "", complex)));
  assert.deepEqual(inspect(empty).fields.map(field => field.name === "bookmark-ref" && field.target), ["Empty"]);
});

it("leaves unsupported REF instructions opaque and preserves neighboring fields", async () => {
  const instructions = ["REF", 'REF "Topic', "REF Topic extra", "REF Topic \\x", "REF Topic".padEnd(257)];
  const output = await convert(document(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join("")
    + field("PAGE", run("1"), false)));
  assert.equal(inspect(output).fields.length, 0);
  assert.equal(inspect(output).text.trim(), "Cache".repeat(instructions.length * 2) + "1");
  assert.ok(decode(output).includes("\\fldinst PAGE"));
});

for (const complex of [false, true]) it(`distinguishes preceding string assignments from bookmark references (${complex})`, async () => {
  const output = await convert(document(field('SET Customer "Assigned"', "", complex)
    + field("REF Customer", run("Saved assignment"), complex)
    + field('ASK Prompt "Enter"', run("Answer"), complex)
    + field("REF Prompt", run("Saved answer"), complex)
    + field("REF Topic", run("Bookmark cache"), complex)));
  assert.deepEqual(inspect(output).fields.map(field => field.name === "bookmark-ref" && field.target), ["Topic"]);
  assert.equal(inspect(output).text.trim(), "Saved assignmentSaved answerBookmark cache");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps REF output atomic and releases storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = fixture("body-ref-complex-target-later"), saved = encode("previous RTF"), scratch = new Set<unknown>();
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
