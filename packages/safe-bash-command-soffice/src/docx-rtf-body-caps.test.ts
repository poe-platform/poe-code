import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {extractRtf, renderRtfSync, tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-rtf-body-caps/wasm.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-body-caps/${name}.docx`, import.meta.url)));
async function convert(source: Uint8Array) {
  const files = new Map([["/source.docx", source]]), original = source.slice();
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(source, original);
  return files.get("/source.rtf")!;
}
// Independent published RTF decoder: retain authored Unicode and inspect the
// effective caps state across groups/plain resets, without using our importer.
async function inspect(output: Uint8Array) {
  const stack: boolean[] = [], runs: {text: string; caps: boolean}[] = [];
  let caps = false;
  for await (const event of extractRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (event.kind === "open") stack.push(caps);
    else if (event.kind === "close") caps = stack.pop()!;
    else if (event.kind === "control" && event.name === "caps") caps = event.parameter !== 0;
    else if (event.kind === "control" && event.name === "plain") caps = false;
    else if (event.kind === "text") runs.push({text: event.text, caps});
  }
  return {runs, text: runs.map(run => run.text).join(""), display: runs.map(run => run.caps ? run.text.toUpperCase() : run.text).join("")};
}
// Edit only actual caps controls, including explicit resets, using tokenizer
// offsets so escaped text and unrelated RTF controls cannot be rewritten.
async function clearCaps(output: Uint8Array) {
  const text = decode(output), edits: {start: number; end: number}[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind !== "control" || token.name !== "caps") continue;
    let end = token.offset + 5;
    if (text[end] === "-") end++;
    while (end < text.length && "0123456789".includes(text[end]!)) end++;
    edits.push({start: token.offset, end});
  }
  let edited = text;
  for (const {start, end} of edits.reverse()) edited = edited.slice(0, start) + "\\caps0" + edited.slice(end);
  return encode(edited);
}

for (const row of recorded.cases) it(`retains editable BODY caps against recorded WASM: ${row.name}`, async () => {
  const input = fixture(row.name), fs = createMemoryFuseFileSystem(), outputs: Uint8Array[] = [];
  assert.equal(createHash("sha256").update(input).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels, "recorded reference RTF reopens match direct DOCX pages");
  const reference = await inspect(encode("{\\rtf1{\\fonttbl{\\f6 Arial;}}" + row.referenceRun + "}"));
  assert.equal(reference.text, "Mixed Case");
  const enabled = row.name === "on" || row.name === "inherited";
  assert.equal(reference.display, enabled ? "MIXED CASE" : "Mixed Case");
  try {
    await writeFuseFile(fs, "/source.docx", input);
    for (const route of ["command", "file"] as const) {
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
      let diagnostic = "";
      const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic); assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/source.rtf"), actual = await inspect(output);
      outputs.push(output);
      assert.equal(actual.text, row.referenceText.slice("Header\n".length), "caps must not replace authored letters");
      assert.equal(actual.display, reference.display + "\n");
      assert.equal((await inspect(await clearCaps(output))).display, row.referenceText.slice("Header\n".length), "independent caps editing restores Mixed Case");
      // Section and content bytes, including the accepted header, stay unchanged.
      // Palette/stylesheet declaration order is independent of capitalization.
      const current = enabled ? decode(output).replaceAll("\\caps", "").replace("Mixed Case", "MIXED CASE") : decode(output);
      assert.equal(current.slice(current.indexOf("\\sectd")), row.previousRtf.slice(row.previousRtf.indexOf("\\sectd")));
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {await fs.destroy();}
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(body: string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
for (const inheritance of ["none", "defaults", "paragraph"] as const)
it(`scopes mixed BODY caps and resets across paragraphs and cells (${inheritance})`, async () => {
  const cases = [
    ["Before", "", inheritance !== "none"],
    ["Inherited", '<w:rStyle w:val="Child"/>', inheritance === "none"],
    ["DirectOff", '<w:rStyle w:val="Child"/><w:caps w:val="0"/>', false],
    ["InheritedOff", '<w:rStyle w:val="OffChild"/>', false],
    ["Enabled", '<w:caps/>', true], ["Same", '<w:caps w:val="true"/>', true],
    ["Off", '<w:caps w:val="false"/>', false], ["After", "", inheritance !== "none"]
  ] as const;
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${inheritance === "defaults" ? '<w:caps/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:caps/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="character" w:styleId="Caps"><w:rPr><w:caps/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Caps"/></w:style>' +
    '<w:style w:type="character" w:styleId="Off"><w:basedOn w:val="Caps"/><w:rPr><w:caps w:val="off"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style>';
  const effects = '<w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="3466A3"/><w:spacing w:val="-17"/><w:w w:val="130"/><w:kern w:val="24"/>';
  const paragraph = `<w:p>${inheritance === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${cases.map(([text, properties]) => run(text, properties + effects)).join("")}</w:p>`;
  const output = await convert(document(paragraph + `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` + `<w:p>${run("Tail", '<w:caps w:val="off"/>')}</w:p>`, styles));
  const actual = await inspect(output), text = cases.map(([text]) => text).join(""), display = cases.map(([text, , caps]) => caps ? text.toUpperCase() : text).join("");
  assert.equal(actual.text, text + "\n" + text + "Tail\n");
  assert.equal(actual.display, display + "\n" + display + "Tail\n");
  assert.equal((await inspect(await clearCaps(output))).display, actual.text);
  for (const [text] of cases) {
    const rtf = decode(output), at = rtf.indexOf(text), start = rtf.lastIndexOf("{", at), properties = rtf.slice(start, at);
    for (const control of ["\\f1", "\\fs36", "\\b", "\\i", "\\ul", "\\strike", "\\expndtw-17", "\\charscalex130", "\\kerning1"]) assert.ok(properties.includes(control), control);
  }
});

it("keeps authored Unicode and split BODY runs across bounded storage chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const text = "MiXeD café🙂ß".repeat(700), caps = '<w:caps/>';
  const output = await convert(document(`<w:p>${run(text.slice(0, 8191), caps)}${run(text.slice(8191), caps)}${run("Tail")}</w:p>`));
  assert.ok(output.length > 16384);
  assert.equal(renderRtfSync(output, {format: "text", signal: new AbortController().signal}), text + "Tail\n");
  assert.equal(decode(output).split("\\caps").length - 1, 2);
  assert.ok(reads > 1 && writes > 1);
});

for (const route of ["command", "file"] as const) for (const mode of ["storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps BODY caps conversion bounded, atomic and clean (${route}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = fixture("on"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputBytes = (await convert(source)).length;
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\caps")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.rtf", saved);
    const args = ["--convert-to", "rtf", "/source.docx"];
    const limits = mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: outputBytes - 1} : {};
    const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = route === "file" ? runSofficeFileCli(args, {filesystem: fs, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
