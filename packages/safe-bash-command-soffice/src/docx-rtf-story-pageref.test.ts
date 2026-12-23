import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import reference from "./fixtures/docx-rtf-story-pageref.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-pageref/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
    return decode(await readFuseFile(fs, "/output/input.rtf"));
  } finally {await fs.destroy();}
}
function inspect(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: {story: string; run: Extract<RtfTextStep, {kind: "text"}>}[] = [];
  const pageStarts: number[] = [];
  let pages = 1, story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "page-number-start") pageStarts.push(event.value);
    else if (event.kind === "page-break") pages++;
    else if (event.kind === "text") runs.push({story, run: event});
    step = parser.next(value);
  }
  return {runs, pageStarts, pages};
}
// The recorded WASM RTF preserves the field in its story but loses the section
// restart. Keep our existing restart at 7; live rereads must yield 8, then 9
// after a page is inserted before Topic. The WASM importer also ignores pgnstarts;
// assert our retained restart independently of that reference limitation.
for (const expected of reference.cases) it(`retains live ${expected.name} in its RTF story`, async () => {
  const input = fixture(expected.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const rtf = await convert(input);
  assert.equal(rtf.split(String.raw`{\*\fldinst PAGEREF Topic \\h}`).length - 1, 1);
  assert.ok(rtf.includes(" 77}"), "preserve the authored result");
  assert.ok(rtf.includes("\\pgnrestart\\pgnstarts7"), "retain the section restart omitted by the recorded oracle RTF");
  assert.ok(rtf.includes("{\\*\\bkmkstart Topic}"));
  assert.ok(rtf.includes("{\\*\\bkmkend Topic}"));
  assert.equal(rtf.split("\\page\n").length - 1, 1);
  const parsed = inspect(rtf), visible = parsed.runs;
  assert.deepEqual(parsed.pageStarts, [7]);
  assert.equal(parsed.pages, 2);
  const inserted = inspect(rtf.replace("\\page\n", "\\page\n{\\pard Inserted page\\par}\\page\n"));
  assert.deepEqual(inserted.pageStarts, [7]);
  assert.equal(inserted.pages, 3);
  const text = (story: string) => visible.filter(item => item.story === story).map(item => item.run.value).join("").trim();
  assert.equal(text(expected.story), "Reference: 77 End.");
  assert.equal(text(expected.story === "header" ? "footer" : "header"), "");
  assert.equal(text("body"), "Body page 1.\nBefore target Target phrase after target.");
  // Expose just the instruction as visible text to check its destination too.
  const instructions = inspect(rtf.replaceAll("{\\*\\fldinst ", "{")).runs;
  assert.ok(instructions.filter(item => item.story === expected.story).map(item => item.run.value).join("").includes(expected.instruction));
  assert.equal(instructions.filter(item => item.story === "body").map(item => item.run.value).join("").includes(expected.instruction), false);
  const cache = visible.filter(item => item.story === expected.story && item.run.value.includes("7"));
  assert.equal(cache.map(item => item.run.value).join(""), "77");
  assert.ok(cache.every(item => item.run.size === 12));
  assert.equal(rtf.includes("\\fldlock"), false);
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function source(complex: boolean, cache: string, instruction = 'PAGEREF &quot;A&amp;é&quot; \\h \\* MERGEFORMAT') {
  const field = complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction.slice(0, 4)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(4)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:b/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>` : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
  const entries = readZipArchiveEntries(fixture("header-pageref-simple-target-later"));
  entries.set("word/parity-header.xml", encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>${run("Before ")}${field}${field}${run(" After", "<w:b/>")}</w:p></w:hdr>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}
for (const complex of [false, true]) for (const cache of ["", run("7", "<w:b/>") + run("7", "<w:b/>")])
it(`preserves adjacent story fields, escaped names and cached styling (${complex}, empty=${!cache})`, async () => {
  const rtf = await convert(source(complex, cache));
  assert.equal(rtf.split(String.raw`{\*\fldinst PAGEREF A&\u233? \\h}`).length - 1, 2);
  const runs = inspect(rtf).runs.filter(item => item.story === "header").map(item => item.run);
  assert.equal(runs.map(run => run.value).join("").trim(), cache ? "Before 7777 After" : "Before  After");
  if (cache) {
    const result = runs.filter(run => run.value.includes("7"));
    assert.equal(result.map(run => run.value).join(""), "7777");
    assert.ok(result.every(run => run.bold));
  }
  assert.ok(rtf.includes(" Before "));
  assert.ok(rtf.includes(" After"));
});
for (const mode of ["storage failure", "cancel field", "cancel publication", "output limit"] as const)
it(`keeps story PAGEREF output atomic and releases storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer-pageref-complex-target-later"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst PAGEREF ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.rtf", saved);
    const pending = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
