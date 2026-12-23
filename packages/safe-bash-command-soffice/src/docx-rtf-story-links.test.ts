import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import reference from "./fixtures/docx-story-external-links/reference.json" with {type: "json"};
import rtfReference from "./fixtures/docx-story-external-links/rtf-reference.json" with {type: "json"};
import fieldReference from "./fixtures/docx-rtf-story-hyperlink-fields.json" with {type: "json"};
import internalFieldReference from "./fixtures/docx-rtf-internal-story-hyperlink-fields.json" with {type: "json"};
import internalReference from "./fixtures/docx-odt-story-internal-links/reference.json" with {type: "json"};
import internalRtfReference from "./fixtures/docx-odt-story-internal-links/rtf-reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name.endsWith("simple") || name.endsWith("complex") ? "docx-odt-hyperlink-fields" : "docx-story-external-links"}/${name}.docx`, import.meta.url)));

function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length, true), groups = new Map<number, number>(), colors = new Map<number, number>();
  const links = new Map<number, {uri: string; story: string; text: string}>();
  const runs: {text: string; story: string; linked: boolean; bold: boolean; italic: boolean; color: number}[] = [];
  const bookmarks: {name: string; start: boolean; story: string; offset: number}[] = [];
  let bookmark = "", story = "body", uri = "", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "bookmark-text") bookmark += event.value;
    else if (event.kind === "bookmark-end") {
      bookmarks.push({name: bookmark, start: event.start, story, offset: runs.filter(run => run.story === story).map(run => run.text).join("").length});
      bookmark = "";
    }
    else if (event.kind === "uri-text") uri += event.value;
    else if (event.kind === "uri-end") {
      assert.ok(event.valid);
      links.set(event.index, {uri, story, text: ""}); uri = "";
    } else if (event.kind === "text") {
      if (event.uri) links.get(event.uri)!.text += event.value;
      runs.push({text: event.value, story, linked: !!event.uri, bold: event.bold, italic: event.italic, color: event.color});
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

// Recorded WASM rereads resolve both page links to the body bookmark on page 2.
// Field inputs must serialize identically to their canonical hyperlink controls.
for (const recorded of [...internalRtfReference.map(recorded => ({...recorded,
  ...internalReference.cases.find(sample => sample.name === `internal-${recorded.story}-element`)!
})), ...internalFieldReference.cases]) it(`retains the recorded ${recorded.name} link and its body bookmark destination`, async t => {
  const input = recorded.name.endsWith("element")
    ? new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-internal-links/${recorded.name}.docx`, import.meta.url)))
    : fixture(recorded.name);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), recorded.inputSHA256);
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/input.rtf"), actual = inspect(output);
  assert.deepEqual(actual.links, [{uri: "#Topic", story: recorded.story, text: "Open guide"}]);
  assert.deepEqual(actual.links, inspect(encode(`{\\rtf1{\\colortbl;\\red0\\green0\\blue0;}{\\${recorded.story} ${recorded.field}}}`)).links);
  assert.equal(actual.runs.filter(run => run.story === recorded.story && !run.linked).map(run => run.text).join("").trim(), "Before  after.");
  assert.ok(actual.runs.filter(run => run.linked).every(run => !run.bold && !run.italic && run.color === 0));
  for (const marker of ["bkmkstart", "bkmkend"]) assert.equal(decode(output).split(`{\\*\\${marker} Topic}`).length - 1, 1);

  const body = actual.runs.filter(run => run.story === "body").map(run => run.text).join("");
  const offset = body.indexOf("Destination");
  assert.ok(offset > 0);
  assert.deepEqual(actual.bookmarks, [
    {name: "Topic", start: true, story: "body", offset},
    {name: "Topic", start: false, story: "body", offset: offset + "Destination".length}
  ]);
  if (!recorded.name.endsWith("element")) {
    const control = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-internal-links/internal-${recorded.story}-element.docx`, import.meta.url)));
    assert.deepEqual(output, await convert(control), "field and element encodings retain identical RTF, including story placement and page breaks");
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
});

// Recorded WASM emits HYPERLINK with this exact query/fragment and only Open
// guide in fldrslt, within the original header/footer. Its RTF-to-PDF reread
// retains the same URI on both pages. The body and unlinked cases are controls.
for (const sample of [...reference.cases, ...fieldReference.cases.map(sample => ({...sample, pages: sample.rereadLinks.map(links => ({links}))}))]) it(`retains the recorded RTF link scope for ${sample.name}`, async t => {
  const input = fixture(sample.name), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
  assert.equal(result.exitCode, 0);
  const output = await readFuseFile(fs, "/output/input.rtf"), actual = inspect(output);
  const story = sample.name.split("-")[1]!;
  assert.deepEqual(actual.links, sample.pages[0]!.links.map(link => ({uri: link.uri, story, text: "Open guide"})));
  const recorded = fieldReference.cases.find(record => record.name === sample.name) ?? rtfReference.find(record => record.story === story);
  if (recorded) {
    assert.deepEqual(actual.links, inspect(encode(`{\\rtf1{\\colortbl;\\red0\\green0\\blue0;}{\\${story} ${recorded.field}}}`)).links);
    for (const page of recorded.rereadLinks) assert.deepEqual(actual.links.map(({uri, text}) => ({uri, text})), page);
  }
  assert.equal(actual.runs.filter(run => run.story === story).map(run => run.text).join("").split("\n")[0], "Before Open guide after.");
  assert.equal(actual.runs.filter(run => run.story === story && !run.linked).map(run => run.text).join("").split("\n")[0], sample.pages[0]!.links.length ? "Before  after." : "Before Open guide after.");
  assert.ok(actual.runs.filter(run => run.linked).every(run => !run.bold && !run.italic && run.color === 0));
  if (sample.name.endsWith("simple") || sample.name.endsWith("complex")) {
    assert.deepEqual(actual, inspect(await convert(fixture(`external-${story}-element`))));
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
});

for (const story of ["header", "footer"]) for (const encoding of ["element", "simple", "complex"]) for (const internal of [false, true])
it(`keeps styled adjacent ${story} runs in one link and escapes its destination (${encoding}, internal=${internal})`, async () => {
  const parts = readZipArchiveEntries(fixture(`external-${story}-element`));
  const path = `word/parity-${story}.xml`, rels = `word/_rels/parity-${story}.xml.rels`;
  parts.set(path, encode(decode(parts.get(path)!).replace('</w:rPr><w:t xml:space="preserve">Open guide</w:t>', '<w:b/></w:rPr><w:t>Open</w:t></w:r><w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve"> guide</w:t>')));
  const target = internal ? '#Topic{café}&quot;back\\slash' : 'https://example.org/{guide}?q=&quot;quoted&quot;&amp;path=back\\slash';
  const xml = decode(parts.get(rels)!), start = xml.indexOf('Target="') + 8, end = xml.indexOf('"', start);
  parts.set(rels, encode(xml.slice(0, start) + target + xml.slice(end)));
  if (internal && encoding === "element") parts.set(path, encode(decode(parts.get(path)!).replace('r:id="rIdGuide"', `w:anchor="${target.slice(1)}"`)));
  if (encoding !== "element") {
    const instruction = `HYPERLINK ${internal ? "\\l " : ""}&quot;${(internal ? target.slice(1) : target).replaceAll("\\", "\\\\").replaceAll("&quot;", "\\&quot;")}&quot;`;
    const opening = encoding === "simple" ? `<w:fldSimple w:instr="${instruction}">`
      : '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        + `<w:r><w:instrText>${instruction.slice(0, 5)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(5)}</w:instrText></w:r>`
        + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
    const closing = encoding === "simple" ? '</w:fldSimple>' : '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    parts.set(path, encode(decode(parts.get(path)!).replace('<w:hyperlink r:id="rIdGuide">', opening).replace('</w:hyperlink>', closing)));
  }
  const actual = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  assert.deepEqual(actual.links, [{story, text: "Open guide", uri: internal ? "#Topic%7Bcaf%C3%A9%7D%22back%5Cslash" : "https://example.org/%7Bguide%7D?q=%22quoted%22&path=back%5Cslash"}]);
  assert.deepEqual(actual.runs.filter(run => run.linked).map(({text, bold, italic, color}) => ({text, bold, italic, color})), [
    ...Array.from("Open", text => ({text, bold: true, italic: false, color: 0})),
    ...Array.from(" guide", text => ({text, bold: false, italic: true, color: 0x123456}))
  ]);
  assert.equal(actual.runs.filter(run => run.story === story && !run.linked).map(run => run.text).join("").trim(), "Before  after.");
});

it("streams a story destination across storage chunks without splitting Unicode", async () => {
  const parts = readZipArchiveEntries(fixture("external-header-element"));
  const path = "word/_rels/parity-header.xml.rels";
  const target = "https://example.org/" + "a".repeat(16364) + "é🚀" + "b".repeat(17000);
  const xml = decode(parts.get(path)!), start = xml.indexOf('Target="') + 8, end = xml.indexOf('"', start);
  parts.set(path, encode(xml.slice(0, start) + target + xml.slice(end)));
  const actual = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  assert.deepEqual(actual.links, [{uri: encodeURI(target), story: "header", text: "Open guide"}]);
});

it("streams an internal story anchor across chunks while preserving styled label boundaries", async () => {
  const anchor = "目é".repeat(5000) + '&quot;{\\}';
  const parts = readZipArchiveEntries(fixture("external-header-element"));
  parts.set("word/parity-header.xml", encode(`<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Before</w:t></w:r><w:hyperlink w:anchor="${anchor}"><w:r><w:rPr><w:b/></w:rPr><w:t>Open</w:t></w:r><w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve"> guide</w:t></w:r></w:hyperlink><w:r><w:t>After</w:t></w:r></w:p></w:hdr>`));
  const actual = inspect(await convert(createStoredZipArchive(Object.fromEntries(parts))));
  assert.deepEqual(actual.links, [{story: "header", text: "Open guide", uri: encodeURI("#" + anchor.replace("&quot;", '"'))}]);
  assert.equal(actual.runs.filter(run => run.story === "header" && !run.linked).map(run => run.text).join("").trim(), "BeforeAfter");
  assert.deepEqual(actual.runs.filter(run => run.linked).map(({text, bold, italic, color}) => ({text, bold, italic, color})), [
    ...Array.from("Open", text => ({text, bold: true, italic: false, color: 0})),
    ...Array.from(" guide", text => ({text, bold: false, italic: true, color: 0x123456}))
  ]);
});

for (const kind of ["external", "internal", "field", "internal field"]) for (const mode of ["output limit", "storage failure", "cancellation"] as const)
it(`keeps ${kind} story hyperlink output atomic and releases storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => fs.destroy());
  const input = kind === "internal field" ? fixture("internal-footer-complex") : kind === "field" ? fixture("external-footer-complex") : kind === "external" ? fixture("external-header-element") : new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-internal-links/internal-header-element.docx", import.meta.url)));
  const previous = encode("existing RTF"), scratch = new Set<unknown>();
  const limit = (await convert(input)).length - 1;
  const write = PagedStorage.prototype.write;
  let reached = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst HYPERLINK")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancellation") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  let stderr = "";
  const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem, signal: controller.signal,
    ...(mode === "output limit" ? {limits: {maxOutputBytes: limit}} : {}),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
  if (mode === "cancellation") await assert.rejects(pending, error => error === failure);
  else {
    assert.equal((await pending).exitCode, 1);
    assert.ok(stderr.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), stderr);
  }
  assert.ok(reached);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
