import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/docx-rtf-hyperlink-fields.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length, false, "docx"), groups = new Map<number, number>(), colors = new Map<number, number>();
  const links = new Map<number, {uri: string; text: string}>();
  const bookmarks: {name: string; start: boolean; offset: number}[] = [];
  const runs: {text: string; linked: boolean; bold: boolean; italic: boolean; color: number}[] = [];
  let uri = "", bookmark = "", offset = 0, step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "uri-text") uri += event.value;
    else if (event.kind === "uri-end") {
      assert.ok(event.valid);
      links.set(event.index, {uri, text: ""}); uri = "";
    } else if (event.kind === "bookmark-text") bookmark += event.value;
    else if (event.kind === "bookmark-end") {
      bookmarks.push({name: bookmark, start: event.start, offset}); bookmark = "";
    } else if (event.kind === "text") {
      if (event.uri) links.get(event.uri)!.text += event.value;
      runs.push({text: event.value, linked: !!event.uri, bold: event.bold, italic: event.italic, color: event.color});
      offset += event.value.length;
    }
    step = parser.next(value);
  }
  return {links: [...links.values()], runs, bookmarks};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}

// Exact recorded WASM fields; the inputs are shared with the ODT/TXT controls.
for (const expected of reference.cases) it(`retains the recorded RTF body field destination and label: ${expected.file}`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-fields/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/input.rtf"), actual = inspect(output);
  assert.deepEqual(actual.links, expected.links);
  assert.deepEqual(actual.links, inspect(encode(`{\\rtf1{\\colortbl;\\red0\\green0\\blue0;} ${expected.field}}`)).links);
  assert.equal(actual.runs.map(run => run.text).join("").trim(), expected.paragraphs.join("\n"));
  assert.equal(actual.runs.filter(run => !run.linked).map(run => run.text).join("").split("\n")[0], expected.links.length ? "Before  after." : expected.paragraphs[0]);
  assert.ok(actual.runs.filter(run => run.linked).every(run => !run.bold && !run.italic && run.color === 0));
  if (expected.links.length) assert.ok(decode(output).includes(`{\\*\\fldinst HYPERLINK "${expected.links[0]!.uri}"}`));
  if (expected.links[0]?.uri === "#Topic") {
    const offset = expected.paragraphs[0]!.length + 1 + "Before target ".length;
    assert.deepEqual(actual.bookmarks, [
      {name: "Topic", start: true, offset},
      {name: "Topic", start: false, offset: offset + "Destination".length}
    ]);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 5))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(5))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
for (const complex of [false, true]) for (const internal of [false, true])
it(`keeps styled, escaped and adjacent HYPERLINK results scoped in a table (${complex}, internal=${internal})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const uri = internal ? '#Topic{café}"back\\slash' : 'https://example.org/{café}?q="quoted"&path=back\\slash#part';
  const instruction = internal ? `HYPERLINK \\l "${uri.slice(1).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
    : `HYPERLINK "${uri.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const cache = run("Open ", '<w:b/><w:color w:val="123456"/>') + field("UNKNOWN", run("guide", "<w:i/>"), complex);
  const output = await convert(document('<w:tbl><w:tr><w:tc><w:p>' + run("Before ")
    + field(instruction, cache, complex)
    + field('HYPERLINK "https://example.org/empty"', "", complex)
    + field('HYPERLINK "https://example.org/other"', run("Second"), complex) + run(" after.")
    + '</w:p></w:tc></w:tr></w:tbl>'));
  const actual = inspect(output);
  assert.deepEqual(actual.links, [{uri: encodeURI(uri).replaceAll('"', "%22"), text: "Open guide"}, {uri: "https://example.org/other", text: "Second"}]);
  assert.equal(actual.runs.map(run => run.text).join("").trim(), "Before Open guideSecond after.");
  assert.deepEqual(actual.runs.filter(run => run.linked).map(({text, bold, italic, color}) => ({text, bold, italic, color})), [
    ...Array.from("Open ", text => ({text, bold: true, italic: false, color: 0x123456})),
    ...Array.from("guide", text => ({text, bold: false, italic: true, color: 0})),
    ...Array.from("Second", text => ({text, bold: false, italic: false, color: 0}))
  ]);
  assert.equal(fetch.mock.callCount(), 0);
});

it("leaves malformed and oversized HYPERLINK instructions as inert cached labels", async () => {
  const instructions = ['HYPERLINK "unterminated', 'HYPERLINK "url" extra', 'HYPERLINK "' + "x".repeat(257) + '"'];
  const output = await convert(document('<w:p>' + instructions.flatMap(instruction => [false, true].map(complex => field(instruction, run("Cache"), complex))).join("") + '</w:p>'));
  assert.deepEqual(inspect(output).links, []);
  assert.equal(inspect(output).runs.map(run => run.text).join("").trim(), "Cache".repeat(6));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps hyperlink-field output atomic and releases scratch storage (${mode})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  t.after(() => fs.destroy());
  const input = document('<w:p>' + field('HYPERLINK \\l "Topic"', run("Open guide"), true) + '</w:p>');
  const saved = encode("previous RTF"), outputLimit = (await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst HYPERLINK")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", saved);
  const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem, signal: controller.signal,
    ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
    stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
  if (mode === "storage failure" || mode === "output limit") {
    assert.equal((await pending).exitCode, 1);
    assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
  } else await assert.rejects(pending, error => error === failure);
  assert.ok(reached);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), saved);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
