import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-table-style-underline/reference.json" with {type: "json"};
import layerReference from "./fixtures/docx-underline-layer-color/reference.json" with {type: "json"};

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
it(`compares document-default underlines with shared table controls (${route})`, async t => {
  const geometry = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) => key === "textShow" ? undefined : typeof item === "number" ? Math.round((item + 1e-10) * 1e6) / 1e6 : item));
  const plain = await convert(await fixture("plain"), route);
  const whole = await convert(await fixture("whole"), route);
  // Missing docDefaults enables kerning; compare like-for-like layout defaults.
  const entries = readZipArchiveEntries(await fixture("whole"));
  const styles = new TextDecoder().decode(entries.get("word/styles.xml"));
  const start = styles.indexOf("<w:docDefaults>"), end = styles.indexOf("</w:docDefaults>") + "</w:docDefaults>".length;
  assert.ok(start >= 0 && end > start);
  entries.set("word/styles.xml", encode(styles.slice(0, start) + styles.slice(end)));
  const noDefaults = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
  for (const kind of ["inherited", "explicit-derived", "no-default", "matching-default", "direct-reset", "no-docdefaults"] as const)
  await t.test(`seeds each table style with document-default underlines (${route}, ${kind})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-underline/table-default-more-next-u-${kind}.docx`, import.meta.url)));
    const control = kind === "inherited" || kind === "direct-reset" ? plain : kind === "no-docdefaults" ? noDefaults : whole;
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, control.pageCount);
    const page = pdf.getPage(0).evaluateDisplayList(), expected = control.getPage(0).evaluateDisplayList();
    assert.deepEqual(geometry(page.glyphs), geometry(expected.glyphs), "default precedence preserves text, fonts, color and layout");
    const expectedPaths = expected.paths.map(path => ({...path, strokeColor: {...path.strokeColor!, r: 0, g: 0, b: 0}}));
    assert.deepEqual(geometry(page.paths), geometry(expectedPaths), "default precedence preserves underline scope, color and geometry");
  });
});

const regions = [
  ["plain", "0600", []], ["firstRow", "0620", [0, 1]], ["lastRow", "0640", [6, 7]],
  ["firstCol", "0680", [0, 2, 4, 6]], ["lastCol", "0700", [1, 3, 5, 7]],
  ["band1Horz", "0400", [0, 1, 4, 5]], ["band2Horz", "0400", [2, 3, 6, 7]],
  ["band1Vert", "0200", [0, 2, 4, 6]], ["band2Vert", "0200", [1, 3, 5, 7]],
  ["nwCell", "06A0", [0]], ["neCell", "0720", [1]], ["swCell", "06C0", [6]], ["seCell", "0740", [7]]
] as const;
for (const route of ["command", "sync"] as const)
for (const [region, , cells] of regions)
it(`selects ${region} table underlines without changing glyphs (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-underline/table-run-regions-next-u-${region}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.glyphs.length, reference.glyphs.length);
  page.glyphs.forEach((glyph, index) => {
    const [text, x, y] = reference.glyphs[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(rgb(glyph.color), [0, 0, 0]);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
  });
  assert.equal(page.paths.length, cells.length);
  page.paths.forEach((path, index) => {
    const [start, end] = path.segments, recorded = reference.paths.whole[cells[index]!]!;
    assert.equal(path.segments.length, 2);
    assert.ok(start?.kind === "move" && end?.kind === "line");
    [start.x, 792 - start.y, end.x, 792 - end.y].forEach((value, i) => assert.ok(Math.abs(value - recorded[i]!) < 0.11));
    assert.equal(path.strokeWidth, 0.6);
    assert.deepEqual(path.dashArray ?? [], []);
    assert.deepEqual(rgb(path.strokeColor!), [0, 102, 153]);
  });
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const underline = (value = "single", color = "006699") => `<w:u w:val="${value}" w:color="${color}"/>`;
function authored({look = 'w:val="0620"', base = underline(), conditional = underline("single", "CC3300"), derived = "", paragraph = "", paragraphBase = underline("single", "008800"), paragraphDerived = "", content = run("Table"), after = "", headers = false, defaults = "", font = "Arial", size = 12, region = "firstRow", columns = 1} = {}) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${Array.from({length: columns}, () => '<w:gridCol w:w="1800"/>').join("")}</w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${headers ? '<w:trPr><w:tblHeader/></w:trPr>' : ""}${Array.from({length: columns}, () => `<w:tc><w:p>${paragraph}${row === 0 ? content : run("Body")}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${after}<w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}"/><w:sz w:val="${size * 2}"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base"><w:rPr>${base}</w:rPr><w:tblStylePr w:type="${region}"><w:rPr>${conditional}</w:rPr></w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style><w:style w:type="paragraph" w:styleId="ParaBase"><w:rPr>${paragraphBase}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/><w:rPr>${paragraphDerived}</w:rPr></w:style><w:style w:type="character" w:styleId="CharBase"><w:name w:val="CharBase"/><w:rPr>${underline("single", "880088")}</w:rPr></w:style><w:style w:type="character" w:styleId="Char"><w:name w:val="Char"/><w:basedOn w:val="CharBase"/></w:style><w:style w:type="paragraph" w:styleId="Off"><w:rPr>${underline("none")}</w:rPr></w:style><w:style w:type="character" w:styleId="CharOff"><w:name w:val="CharOff"/><w:rPr>${underline("none")}</w:rPr></w:style></w:styles>`)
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
    assert.deepEqual(paints(await convert(input, route)), expected([["Outside", null], ["Para", [0, 136, 0]], ["Char", [136, 0, 136]], ["Off", null], ["Direct", [17, 34, 51]], ["None", null], ["Auto", [255, 255, 255]], ["ResetBodyBodyBody", [0, 136, 0]], ["After", null]]));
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

for (const route of ["command", "sync"] as const) {
  for (const [region, look, cells] of regions.slice(1))
  for (const enabled of [true, false])
  it(`inherits ${region} underlines with whole defaults and masks (${route}, ${enabled})`, async () => {
    const input = authored({region, columns: 2, look: `w:val="${enabled ? look : "0600"}"`, defaults: underline("none")});
    assert.deepEqual(paints(await convert(input, route)), expected([
      ["Outside", null], ...Array.from({length: 8}, (_, cell): [string, number[] | null] =>
        [cell < 2 ? "Table" : "Body", enabled && (cells as readonly number[]).includes(cell) ? [204, 51, 0] : null]), ["After", null]
    ]));
  });
  it(`resolves column and corner resets, run overrides, wrapping and neighboring tables (${route})`, async () => {
    const text = "Wrapped table words preserve their underlines";
    const after = '<w:tbl><w:tr><w:tc><w:p>' + run("Neighbor") + '</w:p></w:tc></w:tr></w:tbl>';
    const options = {region: "firstCol", columns: 2, look: 'w:val="06E0"', content: run(text), after,
      derived: `<w:tblStylePr w:type="nwCell"><w:rPr>${underline("none")}</w:rPr></w:tblStylePr><w:tblStylePr w:type="swCell"><w:rPr>${underline("single", "880088")}</w:rPr></w:tblStylePr>`};
    const pdf = await convert(authored(options), route);
    const control = await convert(authored({...options, base: "", conditional: "", derived: ""}), route);
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, control.getPage(0).evaluateDisplayList().glyphs);
    assert.deepEqual(paints(pdf), expected([["Outside" + text.split(" ").join(""), null], [text.split(" ").join(""), [0,102,153]],
      ["Body", [204,51,0]], ["Body", [0,102,153]], ["Body", [204,51,0]], ["Body", [0,102,153]], ["Body", [136,0,136]], ["Body", [0,102,153]], ["NeighborAfter", null]]));
    const overrides = authored({region: "firstCol", columns: 2, look: 'w:val="0680"', paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>',
      content: run("Char", '<w:rStyle w:val="Char"/>') + run("Reset", underline("none")) + run("Direct", underline("single", "112233"))});
    assert.deepEqual(paints(await convert(overrides, route)), expected([["Outside", null], ...Array.from({length: 2}, (): [string, number[] | null][] =>
      [["Char", [136,0,136]], ["Reset", null], ["Direct", [17,34,51]]]).flat(), ["Body".repeat(6), [0,136,0]], ["After", null]]));
  });
  it(`lets wholeTable conditional underlines override the base definition (${route})`, async () => {
    assert.deepEqual(paints(await convert(authored({region: "wholeTable"}), route)), expected([["Outside", null], ["TableBodyBodyBody", [204,51,0]], ["After", null]]));
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table underlines bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: underline("none", "0000FF"), conditional: "",
    paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>', paragraphBase: '<w:u w:val="single"/>'});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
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

for (const route of ["command", "sync"] as const)
it(`inherits underline RGB independently of conditional kind (${route})`, async () => {
  for (const [region, look, cells] of regions.filter(([name]) => ["firstRow", "band1Horz", "firstCol"].includes(name))) {
    for (const conditional of ['<w:u w:val="single"/>', "", underline("single", "0000FF"), underline("single", "008800"), underline("none"), underline("single", "auto")]) {
      const input = authored({region, columns: 2, look: `w:val="${look}"`, base: underline("single", "0000FF"), conditional});
      const selected = conditional.includes('"none"') ? null : conditional.includes('"008800"') ? [0,136,0] : conditional.includes('"auto"') ? [255,255,255] : [0,0,255];
      assert.deepEqual(paints(await convert(input, route)), expected([
        ["Outside", null], ...Array.from({length: 8}, (_, cell): [string, number[] | null] =>
          [cell < 2 ? "Table" : "Body", (cells as readonly number[]).includes(cell) ? selected : [0,0,255]]), ["After", null]
      ]));
    }
  }
});
for (const route of ["command", "sync"] as const)
it(`inherits table underline color through nested styles and resets direct kind overrides (${route})`, async () => {
  const input = authored({conditional: '<w:u w:val="single"/>',
    derived: '<w:rPr><w:u w:val="single"/></w:rPr><w:tblStylePr w:type="firstRow"><w:rPr><w:u w:val="single"/></w:rPr></w:tblStylePr>',
    content: run("Inherited", '<w:u w:val="single"/>') + run("Auto", underline("single", "auto")) + run("Off", '<w:u w:val="none"/>')});
  assert.deepEqual(paints(await convert(input, route)), expected([["Outside", null], ["Inherited", [0,0,0]], ["Auto", [255,255,255]], ["Off", null], ["BodyBodyBody", [0,102,153]], ["After", null]]));
});

for (const route of ["file", "async"] as const)
it(`preserves kind-only table underline inheritance through ${route}`, async () => {
  const input = authored({conditional: '<w:u w:val="single"/>'});
  assert.deepEqual(paints(await convert(input, route)), expected([["Outside", null], ["TableBodyBodyBody", [0,102,153]], ["After", null]]));
});
for (const route of ["command", "sync"] as const)
it(`uses text color when no underline layer specifies RGB (${route})`, async () => {
  const input = authored({base: '<w:u w:val="single"/>', conditional: '<w:u w:val="single"/>'});
  assert.deepEqual(paints(await convert(input, route)), expected([["Outside", null], ["TableBodyBodyBody", [0,0,0]], ["After", null]]));
});

// Independent recorded conversions distinguish paragraph/table property merging
// from a character style or direct formatting replacing the underline item.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [name, strokes] of Object.entries(layerReference.paths)) {
  if ((route === "file" || route === "async") && !["paragraph-none-single", "paragraph-single-single", "conditional-single-single", "direct-single-single", "character-single-double-explicit"].includes(name)) continue;
  it(`matches recorded underline layer color and geometry (${route}, ${name})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-underline-layer-color/${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.glyphs.length, reference.glyphs.length);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = reference.glyphs[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(rgb(glyph.color), [0, 0, 0]);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
    });
    const paths = page.paths.map(path => {
      const [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.deepEqual(path.dashArray ?? [], []);
      return [start.x, 792 - start.y, end.x, path.strokeWidth!, ...rgb(path.strokeColor!)];
    }).sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);
    assert.equal(paths.length, strokes.length);
    paths.forEach((path, index) => {
      const stroke = strokes[index]!;
      path.slice(0, 4).forEach((value, coordinate) => assert.ok(Math.abs(value - stroke[coordinate]!) < 0.11, `${name}: ${value} vs ${stroke[coordinate]}`));
      assert.deepEqual(path.slice(4), stroke.slice(4).map(value => Math.round(value * 255)), name);
    });
  });
}

for (const route of ["command", "sync"] as const)
it(`preserves disabled paragraph underline paint for a derived kind (${route})`, async () => {
  const options = {base: underline("none", "0000FF"), conditional: "", paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>',
    paragraphBase: underline("none", "008800")};
  const plain = (await convert(authored(options), route)).getPage(0).evaluateDisplayList();
  assert.equal(plain.paths.length, 0, "disabled paint does not enable a line");
  for (const [paragraphDerived, paint] of [
    ['<w:u w:val="single"/>', [0,136,0]],
    [underline("single", "auto"), [255,255,255]],
    [underline("single", "0000FF"), [0,0,255]]
  ] as const) {
    const pdf = await convert(authored({...options, paragraphDerived}), route);
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, plain.glyphs);
    assert.deepEqual(paints(pdf), expected([["Outside", null], ["TableBodyBodyBody", [...paint]], ["After", null]]));
  }
});
