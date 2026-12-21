import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {rtfTextSteps} from "./rtf-text.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-story-smallcaps/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-rtf-story-smallcaps/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; region: string; sha256: string; referenceRun: string; referencePixels: unknown; directPixels: unknown; previousSha256: string}[];
};
async function convert(source: Uint8Array) {
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, original);
  return files.get("/source.rtf")!;
}
function scopedRun(output: Uint8Array, text: string, enabled: boolean) {
  const rtf = decode(output), at = rtf.indexOf(text);
  assert.ok(at >= 0, `missing authored letters: ${text}`);
  const start = rtf.lastIndexOf("{", at), delimiter = rtf.indexOf(" ", start);
  assert.ok(delimiter < at && rtf.indexOf("}", start) >= at + text.length, `text outside run group: ${text}`);
  const properties = rtf.slice(start + 1, delimiter).split("\\");
  assert.ok(properties.includes("plain"), "each story run resets inherited RTF properties");
  assert.equal(properties.includes("scaps"), enabled, text);
  return properties;
}

// Change only actual property controls, leaving escaped text and other bytes intact.
async function clearSmallCaps(output: Uint8Array) {
  const text = decode(output), edits: {start: number; end: number}[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind !== "control" || token.name !== "scaps") continue;
    let end = token.offset + 6;
    if (text[end] === "-") end++;
    while (end < text.length && "0123456789".includes(text[end]!)) end++;
    edits.push({start: token.offset, end});
  }
  let edited = text;
  for (const {start, end} of edits.reverse()) edited = edited.slice(0, start) + "\\scaps0" + edited.slice(end);
  return encode(edited);
}

for (const row of recorded.cases) it(`retains recorded WASM RTF small caps: ${row.name}`, async () => {
  const source = fixture(row.name), fs = createMemoryFuseFileSystem(), outputs: Uint8Array[] = [];
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  assert.deepEqual(row.referencePixels, row.directPixels, "recorded RTF reread matches direct DOCX at 144/288 DPI");
  const enabled = row.referenceRun.split("\\").filter(control => control === "scaps" || control === "scaps0").at(-1) === "scaps";
  try {
    await writeFuseFile(fs, "/source.docx", source);
    for (const route of ["command", "file"] as const) {
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
      let diagnostic = "";
      const io = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic); assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, "/source.rtf"), rtf = decode(output);
      outputs.push(output);
      assert.ok(rtf.includes("Mixed Case"));
      assert.ok(!rtf.includes("MIXED CASE"), "display small caps must preserve authored letters");
      if (row.region !== "body") {
        const properties = scopedRun(output, "Mixed Case", enabled);
        for (const property of ["f1", "fs36", "cf1", "kerning0"]) assert.ok(properties.includes(property), property);
        assert.ok(rtf.indexOf(`{\\${row.region} `) < rtf.indexOf("Mixed Case"));
        scopedRun(await clearSmallCaps(output), "Mixed Case", false);
      } else assert.equal(rtf.includes("\\scaps"), enabled);
      assert.equal(letters(await clearSmallCaps(output)), letters(output), "editing small caps recovers the same authored text");
      const before = row.region !== "body" && enabled ? rtf.replace("\\scaps", "") : rtf;
      assert.equal(createHash("sha256").update(before).digest("hex"), row.previousSha256, "every other writer byte stays unchanged");
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  } finally {await fs.destroy();}
});

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(paragraph: (region: string) => string, styles = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph("header")}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph("footer")}</w:ftr>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
// This reader returns the authored letters, without applying the small-caps display
// property. Keeping them proves that clearing caps can recover the source text.
function letters(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let text = "", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text" && event.value !== "\n") text += event.value;
    step = parser.next(value);
  }
  return text;
}

for (const inheritance of ["none", "defaults", "paragraph"] as const)
it(`scopes story small caps across mixed runs and direct/inherited resets (${inheritance})`, async () => {
  // A character small-caps style toggles the already-active paragraph/default case.
  const cases = [
    ["Before", "", inheritance !== "none"],
    ["Inherited", '<w:rStyle w:val="Child"/>', inheritance === "none"],
    ["DirectOff", '<w:rStyle w:val="Child"/><w:smallCaps w:val="0"/>', false],
    ["InheritedOff", '<w:rStyle w:val="OffChild"/>', false],
    ["Enabled", '<w:smallCaps/>', true],
    ["Same", '<w:smallCaps w:val="true"/>', true],
    ["Off", '<w:smallCaps w:val="false"/>', false],
    ["Caps", '<w:caps/>', false],
    ["After", "", inheritance !== "none"]
  ] as const;
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/>${inheritance === "defaults" ? '<w:smallCaps/>' : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>' +
    '<w:style w:type="character" w:styleId="Caps"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Caps"/></w:style>' +
    '<w:style w:type="character" w:styleId="Off"><w:basedOn w:val="Caps"/><w:rPr><w:smallCaps w:val="off"/></w:rPr></w:style><w:style w:type="character" w:styleId="OffChild"><w:basedOn w:val="Off"/></w:style>';
  const effects = '<w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="3466A3"/><w:spacing w:val="-17"/><w:w w:val="130"/><w:kern w:val="24"/>';
  const output = await convert(document(region => `<w:p>${inheritance === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${cases.map(([text, properties]) => run(region + text, properties + effects)).join("")}</w:p>`, styles));
  for (const region of ["header", "footer"]) for (const [text, , smallCaps] of cases) {
    const properties = scopedRun(output, region + text, smallCaps);
    assert.equal(properties.includes("caps"), text === "Caps");
    for (const property of ["f1", "fs36", "cf1", "b", "i", "ul", "strike", "expndtw-17", "charscalex130", "kerning1"]) assert.ok(properties.includes(property), property);
  }
  assert.ok(decode(output).includes("Arial;"));
  const authoredStories = ["header", "footer"].map(region => cases.map(([text]) => region + text).join("")).join("");
  assert.ok(letters(output).startsWith(authoredStories));
});

it("preserves equivalent split story runs and their original letters", async () => {
  const styles = '<w:style w:type="character" w:styleId="Caps"><w:rPr><w:smallCaps/><w:rFonts w:ascii="Arial"/><w:sz w:val="36"/></w:rPr></w:style>';
  const inherited = '<w:rStyle w:val="Caps"/>';
  const whole = await convert(document(region => `<w:p>${run(region + "Mixed Case", inherited)}</w:p>`, styles));
  const split = await convert(document(region => `<w:p>${run(region + "Mixed", inherited)}${run(" Case", inherited + '<w:smallCaps w:val="1"/>')}</w:p>`, styles));
  assert.equal(letters(split), letters(whole));
  for (const region of ["header", "footer"]) {
    scopedRun(whole, region + "Mixed Case", true);
    scopedRun(split, region + "Mixed", true);
  }
  const rtf = decode(split);
  for (let at = rtf.indexOf(" Case"); at !== -1; at = rtf.indexOf(" Case", at + 5)) {
    const start = rtf.lastIndexOf("{", at);
    assert.ok(rtf.slice(start, at).split("\\").some(control => control === "scaps" || control.startsWith("scaps ")));
  }
});

it("keeps small-cap Unicode story text intact across bounded storage chunks", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    reads++; assert.ok(size <= 65536); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    writes++; assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  const text = "MiXeD café🙂".repeat(400);
  const output = await convert(document(region => `<w:p>${run(region + text, '<w:smallCaps/><w:sz w:val="2"/>')}${run("After", '<w:sz w:val="2"/>')}</w:p>`));
  assert.ok(output.length > 16384, "RTF escaping spans multiple output chunks");
  assert.equal(letters(output), "header" + text + "Afterfooter" + text + "AfterBody");
  assert.equal(decode(output).split("\\scaps").length - 1, 2);
  assert.ok(reads > 1 && writes > 1);
});

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps small-cap story RTF export bounded, atomic and clean (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = fixture("header-on"), original = source.slice(), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputBytes = (await convert(source)).length;
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\scaps")) {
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
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: outputBytes - 1} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const output = await readFuseFile(backing, "/source.rtf");
      scopedRun(output, "Mixed Case", true);
      assert.deepEqual(output, await convert(source), "command/file and async outputs must be byte-identical");
    } else {
      if (mode === "storage failure" || mode === "output limit") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
