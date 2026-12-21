import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
// Font choices and advances recorded from LibreOffice WASM 24.8.8.0, converter 2.7.2.
for (const route of ["command", "sync"] as const)
it(`inherits table-style fonts and honors selection and direct resets (${route})`, async () => {
  for (const [name, selected] of [["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["override", [1]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-fonts/table-text-more-next-rFonts-${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2");
    glyphs.forEach((g, i) => {
      const mono = (selected as readonly number[]).includes(Math.floor(i / 4));
      assert.equal(g.fontSize, 12);
      assert.deepEqual(g.color, {r: 0, g: 0, b: 0});
      assert.equal(g.fontName, mono ? "LiberationMono" : name === "override" && i < 4 ? "LiberationSerif" : "LiberationSans", `${name}: glyph ${i}`);
      if (mono && i % 4) assert.ok(Math.abs(g.matrix[4] - glyphs[i - 1]!.matrix[4] - 7.2) < 0.001);
    });
  }
});

// Cell selections and font families recorded from converter 2.7.2.
for (const route of ["command", "sync"] as const)
for (const [region, selected] of [
  ["plain", []], ["firstRow", [0,1]], ["lastRow", [6,7]],
  ["firstCol", [0,2,4,6]], ["lastCol", [1,3,5,7]],
  ["band1Horz", [0,1,4,5]], ["band2Horz", [2,3,6,7]],
  ["band1Vert", [0,2,4,6]], ["band2Vert", [1,3,5,7]],
  ["nwCell", [0]], ["neCell", [1]], ["swCell", [6]], ["seCell", [7]]
] as const)
it(`selects table-style fonts in ${region} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-fonts/table-run-regions-next-rFonts-${region}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2");
  glyphs.forEach((g, i) => {
    const mono = (selected as readonly number[]).includes(Math.floor(i / 4));
    assert.equal(g.fontName, mono ? "LiberationMono" : "LiberationSans", `${region}: glyph ${i}`);
    assert.ok(Math.abs(792 - g.baselineY - ((mono ? 87 : 88.25) + Math.floor(i / 8) * 30)) < 0.01);
    if (i % 4 === 0) assert.ok(Math.abs(g.matrix[4] - (95.1 + Math.floor(i / 4) % 2 * 120)) < 0.11);
    assert.equal(g.fontSize, 12);
    assert.deepEqual(g.color, {r: 0, g: 0, b: 0});
    if (mono && i % 4) assert.ok(Math.abs(g.matrix[4] - glyphs[i - 1]!.matrix[4] - 7.2) < 0.001);
  });
});

// Recorded reference families for document defaults seeded into each table style.
for (const route of ["command", "file", "async", "sync"] as const)
it(`resolves per-style document-default fonts (${route})`, async () => {
  for (const [name, family] of [
    ["table-three-runs-returned-rFonts-whole-basedon", "LiberationSans"],
    ["table-default-shadow-next-rFonts-parent-first", "LiberationSans"],
    ["table-default-shadow-next-rFonts-explicit-derived", "LiberationMono"],
    ["table-default-shadow-next-rFonts-no-docdefaults", "LiberationMono"],
    ["table-default-shadow-next-rFonts-matching-default", "LiberationMono"]]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-fonts/${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2");
    for (const glyph of glyphs) {
      assert.equal(glyph.fontName, family, name);
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});

// Exact inputs and compact glyph metrics from LibreOffice WASM 24.8.8.0,
// converter 2.7.2. The hAnsi-only cases retain the whole-table ASCII slot.
for (const route of ["command", "file", "async", "sync"] as const)
it(`inherits table ASCII slots independently of conditional hAnsi (${route})`, async () => {
  const expected = JSON.parse(await readFile(new URL("./fixtures/docx-table-font-slots/expected.json", import.meta.url), "utf8")) as Record<string, [string, string, number, number, number][]>;
  for (const [name, reference] of Object.entries(expected)) {
    if ((route === "file" || route === "async") && name !== "firstRow-hansi-only" && name !== "firstRow-ascii-only") continue;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-font-slots/${name}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.length, reference.length);
    glyphs.forEach((glyph, index) => {
      const [text, family, size, x, y] = reference[index]!;
      assert.equal(glyph.unicode, text, name);
      assert.equal(glyph.fontName, family.split("+").at(-1), `${name}: glyph ${index}`);
      assert.equal(glyph.fontSize, size);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - x) <= 0.2, `${name}: glyph ${index} x`);
      assert.ok(Math.abs(glyph.baselineY - y) <= 0.2, `${name}: glyph ${index} baseline`);
    });
  }
});

const font = (name: string) => `<w:rFonts w:ascii="${name}" w:hAnsi="${name}"/>`;
const conditional = (name: string) => `<w:tblStylePr w:type="firstRow"><w:rPr>${font(name)}</w:rPr></w:tblStylePr>`;
function authored({base = `<w:rPr>${font("Courier New")}</w:rPr>`, derived = "", look = 'w:val="0620"', paragraph = "", run = "", definitions = "", text = "Target", theme = "", columns = 1, secondTable = false} = {}) {
  const p = (text: string, properties = "", runProperties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${p("Before")}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid>${Array.from({length: columns}, () => '<w:gridCol w:w="1800"/>').join("")}</w:tblGrid>${[0,1,2].map(() => `<w:tr>${Array.from({length: columns}, () => `<w:tc>${p(text, paragraph, run)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${secondTable ? `<w:tbl><w:tr><w:tc>${p("Other")}</w:tc></w:tr></w:tbl>` : ""}${p("After")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr>${font("Arial")}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`),
    ...(theme ? {
      "word/theme/theme1.xml": encode(theme),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>')
    } : {})
  });
}
for (const route of ["command", "sync"] as const) {
  for (const [label, options, families] of [
    ["default shadows inherited whole", {}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["authored whole", {derived: `<w:rPr>${font("Courier New")}</w:rPr>`}, ["LiberationMono", "LiberationMono", "LiberationMono"]],
    ["inherited first row", {base: conditional("Courier New")}, ["LiberationMono", "LiberationSans", "LiberationSans"]],
    ["explicit selection", {base: conditional("Courier New"), look: 'w:val="0600" w:firstRow="true"'}, ["LiberationMono", "LiberationSans", "LiberationSans"]],
    ["explicit disabled", {base: conditional("Courier New"), look: 'w:val="0620" w:firstRow="off"'}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["conditional reset", {derived: conditional("Arial")}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["whole reset", {derived: `<w:rPr>${font("Arial")}</w:rPr>`}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["direct reset", {run: font("Arial")}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["hAnsi only", {derived: '<w:rPr><w:rFonts w:hAnsi="Courier New"/></w:rPr>'}, ["LiberationMono", "LiberationMono", "LiberationMono"]],
    ["conditional slot from parent", {base: conditional("Times New Roman"), derived: '<w:tblStylePr w:type="firstRow"><w:rPr><w:rFonts w:hAnsi="Courier New"/></w:rPr></w:tblStylePr>'}, ["LiberationSerif", "LiberationSans", "LiberationSans"]],
    ["unused conditional hAnsi theme", {derived: `<w:rPr>${font("Times New Roman")}</w:rPr><w:tblStylePr w:type="firstRow"><w:rPr><w:rFonts w:hAnsiTheme="unresolved"/></w:rPr></w:tblStylePr>`}, ["LiberationSerif", "LiberationSerif", "LiberationSerif"]],
    ["default paragraph precedence", {definitions: `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr>${font("Arial")}</w:rPr></w:style>`}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["character over paragraph", {paragraph: '<w:pStyle w:val="P"/>', run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr>${font("Times New Roman")}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${font("Arial")}</w:rPr></w:style>`}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["paragraph precedence", {paragraph: '<w:pStyle w:val="P"/>', definitions: `<w:style w:type="paragraph" w:styleId="PB"><w:name w:val="PB"/><w:rPr>${font("Times New Roman")}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:basedOn w:val="PB"/></w:style>`}, ["LiberationSerif", "LiberationSerif", "LiberationSerif"]],
    ["character precedence", {run: '<w:rStyle w:val="C"/>', definitions: `<w:style w:type="character" w:styleId="CB"><w:name w:val="CB"/><w:rPr>${font("Times New Roman")}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:basedOn w:val="CB"/></w:style>`}, ["LiberationSerif", "LiberationSerif", "LiberationSerif"]],
    ["direct over character", {run: `<w:rStyle w:val="C"/>${font("Arial")}`, definitions: `<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${font("Times New Roman")}</w:rPr></w:style>`}, ["LiberationSans", "LiberationSans", "LiberationSans"]],
    ["theme font", {derived: '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/></w:rPr>', theme: '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Courier New"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>'}, ["LiberationMono", "LiberationMono", "LiberationMono"]],
    ["wrapped text", {derived: `<w:rPr>${font("Courier New")}</w:rPr>`, text: "Long words wrap over several lines"}, ["LiberationMono", "LiberationMono", "LiberationMono"]]
  ] as const) it(`resolves ${label} without leaking table fonts (${route})`, async () => {
    const pdf = await convert(authored(options), route);
    const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
    const text = "text" in options ? options.text : "Target";
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), `Before${text.repeat(3)}After`.split(" ").join(""));
    let offset = 0;
    for (const [value, family] of [["Before", "LiberationSans"], ...families.map(f => [text, f]), ["After", "LiberationSans"]]) {
      for (const char of value!) {
        if (char === " " && glyphs[offset]?.unicode !== " ") continue;
        assert.equal(glyphs[offset++]?.fontName, family, label);
      }
    }
    if (label === "wrapped text") assert.ok(new Set(glyphs.filter(g => g.fontName === "LiberationMono").map(g => g.baselineY)).size > 3);
  });
}

const regionFont = (region: string, value = "Courier New") => `<w:tblStylePr w:type="${region}"><w:rPr>${font(value)}</w:rPr></w:tblStylePr>`;
for (const route of ["command", "sync"] as const)
for (const [label, options, selected] of [
  ["inherited column", {base: regionFont("lastCol"), look: 'w:val="0700"'}, [1,3,5]],
  ["derived conditional reset", {base: regionFont("lastCol"), derived: regionFont("lastCol", "Arial"), look: 'w:val="0700"'}, []],
  ["conditional before whole", {derived: `<w:rPr>${font("Courier New")}</w:rPr>` + regionFont("lastCol", "Arial"), look: 'w:val="0700"'}, [0,2,4]],
  ["wholeTable conditional", {base: regionFont("wholeTable")}, [0,1,2,3,4,5]],
  ["column disabled", {base: regionFont("lastCol"), look: 'w:val="0600"'}, []],
  ["column explicitly disabled", {base: regionFont("lastCol"), look: 'w:val="0700" w:lastColumn="0"'}, []],
  ["last row disabled", {base: regionFont("lastRow"), look: 'w:val="0600"'}, []],
  ["horizontal bands disabled", {base: regionFont("band1Horz") + regionFont("band2Horz"), look: 'w:val="0600"'}, []],
  ["vertical bands disabled", {base: regionFont("band1Vert") + regionFont("band2Vert"), look: 'w:val="0600"'}, []],
  ["corner requires both edges", {base: regionFont("seCell"), look: 'w:val="0640"'}, []],
  ["corner before row and column", {base: regionFont("lastRow") + regionFont("lastCol") + regionFont("seCell", "Arial"), look: 'w:val="0740"'}, [1,3,4]],
  ["row before column", {base: regionFont("lastRow", "Arial") + regionFont("lastCol"), look: 'w:val="0740"'}, [1,3]],
  ["vertical before horizontal band", {base: regionFont("band1Vert") + regionFont("band1Horz", "Arial"), look: 'w:val="0000"'}, [0,2,4]],
  ["ASCII column survives row hAnsi", {base: regionFont("lastCol"), derived: '<w:tblStylePr w:type="firstRow"><w:rPr><w:rFonts w:hAnsi="Times New Roman"/></w:rPr></w:tblStylePr>', look: 'w:val="0720"'}, [1,3,5]],
  ["regional direct reset", {base: regionFont("lastCol"), look: 'w:val="0700"', run: font("Arial")}, []],
  ["regional paragraph reset", {base: regionFont("lastCol"), look: 'w:val="0700"', paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style>'}, []],
  ["regional character reset", {base: regionFont("lastCol"), look: 'w:val="0700"', run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style>'}, []],
  ["regional wrapping", {base: regionFont("lastCol"), look: 'w:val="0700"', text: 'Long words wrap over several lines'}, [1,3,5]]
] as const)
it(`resolves ${label} per cell (${route})`, async () => {
  const pdf = await convert(authored({...options, columns: 2, secondTable: true}), route);
  const glyphs = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat().filter(g => g.unicode !== ' ');
  const text = ('text' in options ? options.text : 'Target').split(' ').join('');
  assert.equal(glyphs.map(g => g.unicode).join(''), `Before${text.repeat(6)}OtherAfter`);
  const expected = [['Before', false], ...Array.from({length: 6}, (_, cell) => [text, (selected as readonly number[]).includes(cell)] as const), ['OtherAfter', false]] as const;
  let offset = 0;
  for (const [value, mono] of expected) for (const ignored of value) {
    assert.equal(glyphs[offset++]?.fontName, mono ? "LiberationMono" : "LiberationSans", label);
  }
  if (label === "regional wrapping") assert.ok(new Set(glyphs.filter(g => g.fontName === "LiberationMono").map(g => g.baselineY)).size > 3);
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style fonts bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-font-slots/firstCol-hansi-only.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > input.byteLength + 2048) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("table style storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "retained storage reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
