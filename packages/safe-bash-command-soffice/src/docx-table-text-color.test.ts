import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import origins from "./fixtures/docx-table-text-color/origins.json" with {type: "json"};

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
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-table-text-color/table-text-style-next-color-${kind}.docx`, import.meta.url)));
}
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const route of ["command", "sync", "file", "async"] as const)
it(`inherits table text color with unchanged font and geometry (${route})`, async () => {
  const control = (await convert(await fixture("plain"), route)).getPage(0).evaluateDisplayList();
  for (const kind of route === "command" || route === "sync" ? ["plain", "whole", "firstRow", "disabled", "override"] : ["override"]) {
    const pdf = await convert(await fixture(kind), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.length, origins.length);
    assert.deepEqual(page.paths, control.paths);
    page.glyphs.forEach((glyph, index) => {
      const [text, x, y] = origins[index]!;
      assert.equal(glyph.unicode, text);
      assert.equal(glyph.fontSize, 12);
      assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
      assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
      const {color, outline, ...geometry} = glyph, {color: ignored, outline: baselineOutline, ...baseline} = control.glyphs[index]!;
      assert.deepEqual(geometry, baseline);
      assert.deepEqual(outline?.segments, baselineOutline?.segments);
      assert.deepEqual(rgb(color), kind === "override" && index < 4 ? [204, 51, 0]
        : kind === "whole" || (kind === "firstRow" || kind === "override") && index < 8 ? [0, 102, 153] : [0, 0, 0], `${kind}: glyph ${index}`);
    });
  }
});

// Recorded reference colors; these controls share the original fixture geometry.
for (const route of ["command", "sync"] as const)
for (const kind of ["inherited", "explicit-derived", "no-default", "matching-default", "direct-reset", "no-docdefaults"])
it(`seeds each table style with document-default color (${route}, ${kind})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-text-color/table-default-more-next-color-${kind}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.length, origins.length);
  page.glyphs.forEach((glyph, index) => {
    const [text, x, y] = origins[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
    assert.deepEqual(rgb(glyph.color), kind === "inherited" || kind === "direct-reset" ? [255, 0, 0] : [0, 0, 255]);
  });
});

// Cell selections recorded from LibreOffice WASM 24.8.8.0, converter 2.7.2.
const colorRegions = [
  ["plain", []], ["firstRow", [0, 1]], ["lastRow", [6, 7]],
  ["firstCol", [0, 2, 4, 6]], ["lastCol", [1, 3, 5, 7]],
  ["band1Horz", [0, 1, 4, 5]], ["band2Horz", [2, 3, 6, 7]],
  ["band1Vert", [0, 2, 4, 6]], ["band2Vert", [1, 3, 5, 7]],
  ["nwCell", [0]], ["neCell", [1]], ["swCell", [6]], ["seCell", [7]]
] as const;
for (const route of ["command", "sync", "file", "async"] as const)
for (const [region, selected] of route === "command" || route === "sync" ? colorRegions : colorRegions.filter(([region]) => region === "lastCol"))
it(`selects table text color for ${region} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-text-color/table-run-regions-next-color-${region}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.length, origins.length);
  page.glyphs.forEach((glyph, index) => {
    const [text, x, y] = origins[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x)) < 0.11);
    assert.ok(Math.abs(792 - glyph.baselineY - Number(y)) < 0.11);
    assert.deepEqual(rgb(glyph.color), (selected as readonly number[]).includes(Math.floor(index / 4)) ? [0, 102, 153] : [0, 0, 0], `cell ${Math.floor(index / 4)}`);
  });
});

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const color = (value: string) => `<w:color w:val="${value}"/>`;
function authored({look = 'w:val="0620"', base = `<w:rPr>${color("006699")}</w:rPr>`, conditional = `<w:rPr>${color("CC3300")}</w:rPr>`, derived = "", paragraph = "", content = run("Table"), after = "", headers = false, region = "firstRow", columns = 1} = {}) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${Array.from({length: columns}, () => '<w:gridCol w:w="1800"/>').join("")}</w:tblGrid>${Array.from({length: 4}, (_, row) => `<w:tr>${headers ? '<w:trPr><w:tblHeader/></w:trPr>' : ""}${Array.from({length: columns}, () => `<w:tc><w:p>${paragraph}${row === 0 ? content : run("Body")}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${after}<w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${color("777777")}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base">${base}<w:tblStylePr w:type="${region}">${conditional}</w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style><w:style w:type="paragraph" w:styleId="ParaBase"><w:rPr>${color("008800")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="character" w:styleId="Char"><w:name w:val="Char"/><w:rPr>${color("880088")}</w:rPr></w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [look, selected] of [['w:val="0600" w:firstRow="1"', true], ['w:val="0620" w:firstRow="0"', false], ['w:firstRow="true"', true], ['w:firstRow="off"', false]] as const)
  it(`inherits base table colors and honors explicit firstRow (${route}, ${look})`, async () => {
    const page = (await convert(authored({look}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.map(g => [g.unicode, rgb(g.color)]), ([["Outside", [119, 119, 119]], ["Table", selected ? [204, 51, 0] : [119, 119, 119]], ["BodyBodyBody", [119, 119, 119]], ["After", [119, 119, 119]]] as const).flatMap(([text, paint]) => Array.from(text, c => [c, paint])));
  });
  it(`preserves paragraph, character, direct and auto color overrides (${route})`, async () => {
    const page = (await convert(authored({paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>', content: run("Para") + run("Char", '<w:rStyle w:val="Char"/>') + run("Black", color("000000")) + run("Auto", color("auto")) + run("Direct", '<w:rStyle w:val="Char"/>' + color("112233")) + run("Reset")}), route)).getPage(0).evaluateDisplayList();
    const expected = [["Outside", [119, 119, 119]], ["Para", [0, 136, 0]], ["Char", [136, 0, 136]], ["BlackAuto", [0, 0, 0]], ["Direct", [17, 34, 51]], ["ResetBodyBodyBody", [0, 136, 0]], ["After", [119, 119, 119]]] as const;
    assert.deepEqual(page.glyphs.map(g => [g.unicode, rgb(g.color)]), expected.flatMap(([text, paint]) => Array.from(text, c => [c, paint])));
  });
  it(`lets a derived first-row color reset its base and retains wrapped text (${route})`, async () => {
    const text = "Wrapped table text keeps every word and its selected color";
    const page = (await convert(authored({content: run(text), derived: `<w:tblStylePr w:type="firstRow"><w:rPr>${color("auto")}</w:rPr></w:tblStylePr>`}), route)).getPage(0).evaluateDisplayList();
    const glyphs = page.glyphs.slice(7, -17);
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), text.split(" ").join(""));
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1);
    assert.ok(glyphs.every(g => rgb(g.color).join() === "0,0,0"));
  });
  it(`keeps whole-table overrides independent of inherited firstRow and neighboring tables (${route})`, async () => {
    const after = '<w:tbl><w:tblPr/><w:tr><w:tc><w:p>' + run("Neighbor") + '</w:p></w:tc></w:tr></w:tbl>';
    const page = (await convert(authored({derived: `<w:rPr>${color("000000")}</w:rPr>`, after}), route)).getPage(0).evaluateDisplayList();
    const expected = [["Outside", [119, 119, 119]], ["Table", [204, 51, 0]], ["BodyBodyBody", [0, 0, 0]], ["NeighborAfter", [119, 119, 119]]] as const;
    assert.deepEqual(page.glyphs.map(g => [g.unicode, rgb(g.color)]), expected.flatMap(([text, paint]) => Array.from(text, c => [c, paint])));
  });
  it(`ignores an unselected malformed conditional color (${route})`, async () => {
    await convert(authored({look: 'w:firstRow="0"', conditional: '<w:rPr><w:color w:themeColor="accent1"/></w:rPr>'}), route);
  });
  it(`uses firstRow for interior header rows only (${route})`, async () => {
    const page = (await convert(authored({look: 'w:firstRow="0"', headers: true}), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(page.glyphs.slice(7, -5).map(g => rgb(g.color)), [...Array.from({length: 5}, () => [119, 119, 119]), ...Array.from({length: 8}, () => [204, 51, 0]), ...Array.from({length: 4}, () => [119, 119, 119])]);
  });
}

for (const route of ["command", "sync"] as const) {
  for (const region of ["firstRow", "lastRow", "firstCol", "lastCol", "band1Horz", "band2Horz", "band1Vert", "band2Vert", "nwCell", "neCell", "swCell", "seCell"])
  it(`ignores disabled table color region ${region} (${route})`, async () => {
    const page = (await convert(authored({region, columns: 2, look: 'w:val="0600"', conditional: '<w:rPr><w:color w:themeColor="accent1"/></w:rPr>'}), route)).getPage(0).evaluateDisplayList();
    assert.ok(page.glyphs.every(g => rgb(g.color).join() === "119,119,119"));
  });
  for (const [name, options, expected] of [
    ["inherited column", {region: "lastCol", look: 'w:val="0700"'}, ["777777", "CC3300", "777777", "CC3300", "777777", "CC3300", "777777", "CC3300"]],
    ["derived column reset", {region: "lastCol", look: 'w:val="0700"', derived: `<w:tblStylePr w:type="lastCol"><w:rPr>${color("auto")}</w:rPr></w:tblStylePr>`}, ["777777", "000000", "777777", "000000", "777777", "000000", "777777", "000000"]],
    ["explicit disabled column", {region: "lastCol", look: 'w:val="0700" w:lastColumn="0"'}, Array(8).fill("777777")],
    ["explicit enabled column", {region: "lastCol", look: 'w:val="0600" w:lastColumn="1"'}, ["777777", "CC3300", "777777", "CC3300", "777777", "CC3300", "777777", "CC3300"]],
    ["wholeTable conditional", {region: "wholeTable", look: 'w:val="0600"', derived: `<w:rPr>${color("112233")}</w:rPr>`}, Array(8).fill("CC3300")],
    ["corner over edges and bands", {region: "band1Horz", look: 'w:val="01E0"', derived: `<w:rPr>${color("112233")}</w:rPr><w:tblStylePr w:type="firstCol"><w:rPr>${color("008800")}</w:rPr></w:tblStylePr><w:tblStylePr w:type="firstRow"><w:rPr>${color("880088")}</w:rPr></w:tblStylePr><w:tblStylePr w:type="nwCell"><w:rPr>${color("auto")}</w:rPr></w:tblStylePr>`}, ["000000", "880088", "008800", "CC3300", "008800", "112233", "008800", "112233"]]
  ] as const)
  it(`resolves table color ${name} (${route})`, async () => {
    const page = (await convert(authored({...options, columns: 2}), route)).getPage(0).evaluateDisplayList();
    const cells = expected.flatMap((paint, cell) => Array.from(cell < 2 ? "Table" : "Body", text => [text, [0, 2, 4].map(offset => parseInt(paint.slice(offset, offset + 2), 16))]));
    assert.deepEqual(page.glyphs.slice(7, -5).map(g => [g.unicode, rgb(g.color)]), cells);
    assert.ok([...page.glyphs.slice(0, 7), ...page.glyphs.slice(-5)].every(g => rgb(g.color).join() === "119,119,119"));
  });
  it(`preserves overrides in selected columns and neighboring tables (${route})`, async () => {
    const content = run("Para") + run("Char", '<w:rStyle w:val="Char"/>') + run("Auto", color("auto")) + run("Direct", color("112233"));
    const after = '<w:tbl><w:tr><w:tc><w:p>' + run("Neighbor") + '</w:p></w:tc></w:tr></w:tbl>';
    const page = (await convert(authored({region: "lastCol", columns: 2, look: 'w:val="0700"', paragraph: '<w:pPr><w:pStyle w:val="Para"/></w:pPr>', content, after}), route)).getPage(0).evaluateDisplayList();
    const first = [["Para", [0, 136, 0]], ["Char", [136, 0, 136]], ["Auto", [0, 0, 0]], ["Direct", [17, 34, 51]]] as const;
    const expected = [["Outside", [119, 119, 119]], ...first, ...first, ["Body".repeat(6), [0, 136, 0]], ["NeighborAfter", [119, 119, 119]]] as const;
    assert.deepEqual(page.glyphs.map(g => [g.unicode, rgb(g.color)]), expected.flatMap(([text, paint]) => Array.from(text, c => [c, paint])));
  });
  it(`wraps selected column text without affecting other cells (${route})`, async () => {
    const text = "Wrapped table text keeps every word and its selected color";
    const pdf = await convert(authored({region: "lastCol", columns: 2, look: 'w:val="0700"', content: run(text)}), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), ("Outside" + text.repeat(2) + "Body".repeat(6) + "After").split(" ").join(""));
    const selected = glyphs.filter(g => rgb(g.color).join() === "204,51,0");
    assert.equal(selected.map(g => g.unicode).join("").split(" ").join(""), (text + "Body".repeat(3)).split(" ").join(""));
    assert.ok(new Set(selected.map(g => g.baselineY)).size > 4);
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table text colors bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({region: "lastCol", columns: 2, look: 'w:val="0700"'});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.2 0 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("text color storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "text color paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
