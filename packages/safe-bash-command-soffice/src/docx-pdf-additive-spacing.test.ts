import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type Location = "body" | "header" | "footer";
function source(location: Location, flag: string | undefined, margins = [[120, 240], [120, 240], [120, 240]], contexts: readonly string[] = [], properties: readonly string[] = [], height = 15840, section = "") {
  const paragraphs = margins.map(([before, after], index) => `<w:p><w:pPr><w:pStyle w:val="A"/><w:spacing w:before="${before}" w:after="${after}"/>${contexts[index] === undefined ? "" : `<w:contextualSpacing w:val="${contexts[index]}"/>`}${properties[index] ?? ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:color w:val="123456"/></w:rPr><w:t>${["Alpha", "Beta", "Gamma"][index]}</w:t></w:r></w:p>`).join("");
  const story = location !== "body";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${story ? '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>BODY</w:t></w:r></w:p>' : paragraphs}<w:sectPr>${story ? `<w:${location}Reference w:type="default" r:id="story"/>` : ""}<w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/>${section}</w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="A"><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr></w:style></w:styles>`),
    ...(flag === undefined ? {} : {"word/settings.xml": encode(`<w:settings xmlns:w="${w}"><w:compat><w:doNotUseHTMLParagraphAutoSpacing${flag === "" ? "" : ` w:val="${flag}"`}/></w:compat></w:settings>`)}),
    ...(story ? {
      [`word/${location}.xml`]: encode(`<w:${location === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${paragraphs}</w:${location === "header" ? "hdr" : "ftr"}>`),
      "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${location}" Target="${location}.xml"/></Relationships>`)
    } : {})
  });
}
async function convert(input: Uint8Array, sync = false) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return PdfDocument.load(files.get("/source.pdf")!);
}
function baselines(pdf: PdfDocument) {
  const page = pdf.getPage(0), lines: {text: string; y: number}[] = [];
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const y = Math.round((page.height - glyph.baselineY) * 100) / 100;
    if (lines.at(-1)?.y !== y) lines.push({text: "", y});
    lines.at(-1)!.text += glyph.unicode;
  }
  return lines;
}
function sameLayout(actual: PdfDocument, expected: PdfDocument) {
  assert.equal(actual.pageCount, expected.pageCount);
  for (let page = 0; page < expected.pageCount; page++)
    assert.deepEqual(actual.getPage(page).evaluateDisplayList(), expected.getPage(page).evaluateDisplayList());
}

// Direct LibreOffice WASM 2.7.2 body baselines: 88.30 / 118.95 / 149.60.
for (const sync of [false, true]) for (const location of ["body", "header", "footer"] as const)
for (const flag of [undefined, "0", "1"]) it(`honors paragraph margin mode ${location}/${flag ?? "absent"} (${sync ? "sync" : "async"})`, async () => {
  const enabled = flag === "1", margins = location === "body" ? [[120, 240], [120, 240], [120, 240]] : [[0, 240], [120, 0]];
  const actual = await convert(source(location, flag, margins), sync);
  const equivalent = margins.map(([before, after], index) => [before! + (enabled && index ? margins[index - 1]![1]! : 0), after!]);
  sameLayout(actual, await convert(source(location, "0", equivalent), sync));
  if (location === "body") assert.deepEqual(baselines(actual), ["Alpha", "Beta", "Gamma"].map((text, index) => ({text, y: [88.3, enabled ? 118.95 : 112.95, enabled ? 149.6 : 137.6][index]})));
});

for (const sync of [false, true]) for (const [name, margins, contexts, effective] of [
  ["zero and unequal margins", [[0, 60], [180, 0], [0, 240]], [], [[0, 60], [240, 0], [0, 240]]],
  ["both contextual", [[120, 240], [120, 240], [120, 240]], ["1", "1", "1"], [[120, 0], [0, 0], [0, 240]]],
  ["mixed contextual", [[120, 240], [120, 240], [120, 240]], ["1", "0", "1"], [[120, 240], [360, 240], [360, 240]]]
] as const) it(`applies additive ${name} (${sync ? "sync" : "async"})`, async () => {
  sameLayout(await convert(source("body", "1", margins.map(pair => [...pair]), contexts), sync), await convert(source("body", "0", effective.map(pair => [...pair])), sync));
});
for (const flag of ["", "true", "on", "false", "off"]) it(`reads the ${flag || "empty"} compatibility flag`, async () => {
  sameLayout(await convert(source("body", flag)), await convert(source("body", ["false", "off"].includes(flag) ? "0" : "1")));
});
for (const sync of [false, true]) for (const [name, properties, height, section] of [
  ["pagination", [], 3900, ""],
  ["keep-next measurement", ["", "<w:keepNext/>"], 4100, ""],
  ["balanced columns", ["", "", '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/><w:cols w:num="2" w:space="720"/></w:sectPr>'], 15840, '<w:type w:val="continuous"/>'],
  ["explicit page breaks", ["", "<w:pageBreakBefore/>", "<w:pageBreakBefore/>"], 15840, ""]
] as const) it(`uses additive margins for ${name} (${sync ? "sync" : "async"})`, async () => {
  const actual = await convert(source("body", "1", undefined, [], properties, height, section), sync);
  if (name === "explicit page breaks") {
    assert.equal(actual.pageCount, 3);
    for (let page = 0; page < 3; page++) assert.equal(Math.round((792 - actual.getPage(page).evaluateDisplayList().glyphs[0]!.baselineY) * 100) / 100, 88.3);
  } else sameLayout(actual, await convert(source("body", "0", [[120, 240], [360, 240], [360, 240]], [], properties, height, section), sync));
});

it("preserves authored margins in editable output", async () => {
  const input = source("body", "1"), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const entries = readZipArchiveEntries(files.get("/source.odt")!);
  const content = new TextDecoder().decode(entries.get("content.xml"));
  assert.ok(content.includes('fo:margin-top="6pt"'));
  assert.ok(content.includes('fo:margin-bottom="12pt"'));
  assert.ok(!content.includes('fo:margin-top="18pt"'));
  assert.ok(new TextDecoder().decode(entries.get("settings.xml")).includes('config:name="AddParaTableSpacing" config:type="boolean">true'));
});

for (const mode of ["file", "command", "layout failure", "cancellation"] as const) it(`keeps additive PDF conversion bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("body", "1"), sentinel = encode("previous PDF"), scratch = new Set<unknown>();
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    return write.call(this, position, bytes);
  });
  const spacing = RetainedOfficeBlocks.prototype.paragraphSpacing;
  t.mock.method(RetainedOfficeBlocks.prototype, "paragraphSpacing", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof spacing>) {
    const result = await spacing.apply(this, args);
    if (this.addParaTableSpacing) {
      reached = true;
      if (mode === "layout failure") throw failure;
      if (mode === "cancellation") controller.abort(failure);
    }
    return result;
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", sentinel);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(baselines(PdfDocument.load(await readFuseFile(backing, "/source.pdf"))).map(line => line.y), [88.3, 118.95, 149.6]);
    } else {
      if (mode === "layout failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: layout failure"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), sentinel);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
