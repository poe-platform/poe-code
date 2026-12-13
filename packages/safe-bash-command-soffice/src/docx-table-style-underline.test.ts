import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-table-style-underline/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
const rgb = (color: {r: number; g: number; b: number}) => [color.r, color.g, color.b].map(n => Math.round(n * 255));
async function fixture(kind: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-underline/table-text-more-next-u-${kind}.docx`, import.meta.url)));
}
for (const route of ["command", "sync", "file", "async"] as const)
it(`inherits table underlines with independent color and unchanged glyphs (${route})`, async () => {
  const control = (await convert(await fixture("plain"), route)).getPage(0).evaluateDisplayList();
  for (const kind of ["plain", "whole", "firstRow", "disabled", "override"] as const) {
    const pdf = await convert(await fixture(kind), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, control.glyphs, "underline does not change glyph paint, fonts, text or layout");
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = reference.glyphs[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(rgb(glyph.color), [0, 0, 0]);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
    });
    assert.equal(page.paths.length, reference.paths[kind].length, kind);
    page.paths.forEach((path, index) => {
      const [start, end] = path.segments, expected = reference.paths[kind][index]!;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      [start.x, 792 - start.y, end.x, 792 - end.y].forEach((value, i) => assert.ok(Math.abs(value - expected[i]!) < 0.11, `${kind}: ${value} vs ${expected[i]}`));
      assert.equal(path.strokeWidth, 0.6);
      assert.deepEqual(path.dashArray ?? [], []);
      assert.deepEqual(rgb(path.strokeColor!), [0, 102, 153]);
    });
  }
});

// Recorded default-precedence controls have the same glyphs and geometry as the original fixtures.
for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of ["inherited", "explicit-derived", "no-default", "matching-default", "direct-reset", "no-docdefaults"] as const)
it(`seeds each table style with document-default underlines (${route}, ${kind})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-underline/table-default-more-next-u-${kind}.docx`, import.meta.url)));
  const control = await convert(await fixture(kind === "inherited" || kind === "direct-reset" ? "plain" : "whole"), route);
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, control.pageCount);
  const page = pdf.getPage(0).evaluateDisplayList(), expected = control.getPage(0).evaluateDisplayList();
  assert.deepEqual(page.glyphs, expected.glyphs, "default precedence preserves text, fonts, color and layout");
  assert.deepEqual(page.paths, expected.paths.map(path => ({...path, strokeColor: {...path.strokeColor!, r: 0, g: 0, b: 0}})), "default precedence preserves underline scope, color and geometry");
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const underline = (value = "single", color = "006699") => `<w:u w:val="${value}" w:color="${color}"/>`;
function authored({look = 'w:val="0620"', base = underline(), conditional = underline("single", "CC3300"), derived = "", paragraph = "", content = run("Table"), after = "", headers = false, defaults = "", font = "Arial", size = 12} = {}) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${headers ? '<w:trPr><w:tblHeader/></w:trPr>' : ""}<w:tc><w:p>${paragraph}${row === 0 ? content : run("Body")}</w:p></w:tc></w:tr>`).join("")}</w:tbl>${after}<w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}"/><w:sz w:val="${size * 2}"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base"><w:rPr>${base}</w:rPr><w:tblStylePr w:type="firstRow"><w:rPr>${conditional}</w:rPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style><w:style w:type="paragraph" w:styleId="ParaBase"><w:rPr>${underline("single", "008800")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="character" w:styleId="CharBase"><w:rPr>${underline("single", "880088")}</w:rPr></w:style><w:style w:type="character" w:styleId="Char"><w:basedOn w:val="CharBase"/></w:style><w:style w:type="paragraph" w:styleId="Off"><w:rPr>${underline("none")}</w:rPr></w:style><w:style w:type="character" w:styleId="CharOff"><w:rPr>${underline("none")}</w:rPr></w:style></w:styles>`)
  });
}
function paints(pdf: PdfDocument) {
  const page = pdf.getPage(0).evaluateDisplayList();
  return page.glyphs.filter(g => g.unicode !== " ").map(glyph => {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && glyph.baselineY - start.y < glyph.fontSize / 2;
    });
    assert.ok(lines.length <= 1, `single underline at ${glyph.unicode}`);
    return [glyph.unicode, lines.length ? rgb(lines[0]!.strokeColor!) : null];
  });
}
const expected = (parts: [string, number[] | null][]) => parts.flatMap(([text, paint]) => Array.from(text, char => [char, paint]));
for (const route of ["command", "sync"] as const) {
  for (const [look, selected] of [['w:val="0600" w:firstRow="1"', true], ['w:val="0620" w:firstRow="0"', false], ['w:firstRow="true"', true], ['w:firstRow="off"', false]] as const)
  it(`inherits table underlines and honors explicit firstRow (${route}, ${look})`, async () => {
    assert.deepEqual(paints(await convert(authored({look}), route)), expected([["Outside", null], ["Table", selected ? [204, 51, 0] : [0, 102, 153]], ["BodyBodyBody", [0, 102, 153]], ["After", null]]));
  });
  it(`preserves conditional inheritance when document defaults reset whole-table underlines (${route})`, async () => {
    assert.deepEqual(paints(await convert(authored({defaults: underline("none")}), route)), expected([["Outside", null], ["Table", [204,51,0]], ["BodyBodyBodyAfter", null]]));
  });
  for (const defaults of ["", underline("none")])
  it(`resolves paragraph, character, direct, auto and none underlines (${route}, default reset: ${!!defaults})`, async () => {
    const input = authored({defaults, paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>', content: run("Para") + run("Char", '<w:rStyle w:val="Char"/>') + run("Off", '<w:rStyle w:val="CharOff"/>') + run("Direct", '<w:rStyle w:val="Char"/>' + underline("single", "112233")) + run("None", underline("none")) + run("Auto", underline("single", "auto")) + run("Reset")});
    assert.deepEqual(paints(await convert(input, route)), expected([["Outside", null], ["Para", [0, 136, 0]], ["Char", [136, 0, 136]], ["Off", null], ["Direct", [17, 34, 51]], ["None", null], ["Auto", [0, 0, 0]], ["ResetBodyBodyBody", [0, 136, 0]], ["After", null]]));
    assert.deepEqual(paints(await convert(authored({defaults, paragraph: '<w:pPr><w:pStyle w:val="Off"/></w:pPr>'}), route)), expected([["OutsideTableBodyBodyBodyAfter", null]]));
  });
  it(`resets inherited conditional underline and keeps adjacent tables independent (${route})`, async () => {
    const after = '<w:tbl><w:tblPr/><w:tr><w:tc><w:p>' + run("Neighbor") + '</w:p></w:tc></w:tr></w:tbl>';
    const input = authored({derived: `<w:tblStylePr w:type="firstRow"><w:rPr>${underline("none")}</w:rPr></w:tblStylePr>`, after});
    assert.deepEqual(paints(await convert(input, route)), expected([["OutsideTable", null], ["BodyBodyBody", [0, 102, 153]], ["NeighborAfter", null]]));
    const wholeReset = authored({derived: `<w:rPr>${underline("none")}</w:rPr>`, defaults: underline("single", "777777")});
    assert.deepEqual(paints(await convert(wholeReset, route)), expected([["Outside", [119,119,119]], ["Table", [204,51,0]], ["BodyBodyBody", null], ["After", [119,119,119]]]));
  });
  it(`uses firstRow for interior header rows and ignores disabled invalid underlines (${route})`, async () => {
    assert.deepEqual(paints(await convert(authored({look: 'w:firstRow="0"', headers: true}), route)), expected([["Outside", null], ["Table", [0,102,153]], ["BodyBody", [204,51,0]], ["Body", [0,102,153]], ["After", null]]));
    await convert(authored({look: 'w:firstRow="0"', conditional: '<w:u w:val="invalid"/>'}), route);
  });
  for (const [font, size] of [["Arial", 12], ["Times New Roman", 18], ["Courier New", 10]] as const)
  it(`keeps wrapping and font metrics with table underlines (${route}, ${font}, ${size})`, async () => {
    const text = "Wrapped table text keeps every word and its selected underline";
    const options = {font, size, content: run(text)};
    const pdf = await convert(authored(options), route), plain = await convert(authored({...options, base: "", conditional: ""}), route);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs, plain.getPage(0).evaluateDisplayList().glyphs);
    assert.ok(new Set(page.glyphs.slice(7, -17).map(g => g.baselineY)).size > 1);
    assert.deepEqual(paints(pdf), expected([["Outside", null], [text.split(" ").join(""), [204,51,0]], ["BodyBodyBody", [0,102,153]], ["After", null]]));
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table underlines bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.2 0 RG")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("underline storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "underline paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
