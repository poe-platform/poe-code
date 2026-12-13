import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-justification/spans.json" with {type: "json"};
import fallbackCases from "./fixtures/docx-table-justification/fallback-spans.json" with {type: "json"};
import inheritedCases from "./fixtures/docx-table-justification/inherited-spans.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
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
    return (await PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"))).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const close = (actual: number, expected: number, tolerance = 0.15) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const fixtures of [cases, fallbackCases, inheritedCases])
for (const route of (fixtures === cases ? ["command", "sync"] : ["command", "file", "async", "sync"]) as Route[])
for (const [name, expected] of Object.entries(fixtures))
it(`inherits table paragraph justification with compatibility precedence: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-justification/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => s[0]).join(""));
  let index = 0;
  for (const [text, x, y, size] of expected) {
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (let offset = 0; offset < String(text).length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, size);
    }
  }
});

const jc = (alignment: string) => `<w:pPr><w:jc w:val="${alignment}"/></w:pPr>`;
// Match defaults to the base alignment here; recorded fixtures cover conflicting defaults.
function authored({normal = "left", paragraph = "", direct = "", whole = "center", defaultAlignment = "", conditional = "", derived = "", look = 'w:val="0600"', compat = "", text = "Cell", after = "", widths = [2400, 3600]} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/><w:tblBorders>${["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="nil"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${Array.from({length: 4}, () => `<w:tr>${widths.map(() => `<w:tc><w:p><w:pPr>${paragraph ? '<w:pStyle w:val="Para"/>' : ""}${direct ? `<w:jc w:val="${direct}"/>` : ""}</w:pPr>${run(text)}</w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${after}<w:p>${run("After")}</w:p><w:sectPr><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault>${jc(defaultAlignment || whole || "right")}</w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">${normal ? jc(normal) : ""}</w:style><w:style w:type="paragraph" w:styleId="ParaBase">${paragraph ? jc(paragraph) : ""}</w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="table" w:styleId="Base">${whole ? jc(whole) : ""}${conditional}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style></w:styles>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:compat>${compat === "" ? "" : `<w:compatSetting w:name="overrideTableStyleFontSizeAndJustification" w:uri="http://schemas.microsoft.com/office/word" w:val="${compat}"/>`}</w:compat></w:settings>`)
  });
}
for (const route of ["command", "sync"] as const) {
  for (const options of [{}, {normal: "", compat: "1"}, {derived: jc("right")}, {derived: jc("left")}, {paragraph: "left"}, {paragraph: "right"}, {direct: "left"}, {direct: "right"}, {whole: "both"}])
  it(`resolves inheritance, defaults and explicit resets ${JSON.stringify(options)} (${route})`, async () => {
    const alignment = options.direct ?? options.paragraph ?? (options.derived ? options.derived.includes('"right"') ? "right" : "left" : options.whole ?? "center");
    const actual = await convert(authored(options), route);
    const expected = await convert(authored({...options, defaultAlignment: options.whole || "center", whole: "", derived: "", direct: alignment}), route);
    assert.deepEqual(actual, expected);
  });
  for (const whole of ["center", ""])
  it(`wraps ${whole || "document-default"} alignment in unequal cells without moving surrounding paragraphs (${route})`, async () => {
    const text = "Wrapped text must stay inside each differently sized cell";
    const actual = await convert(authored({text, whole}), route);
    const expected = await convert(authored({text, whole: "", direct: whole || "right"}), route);
    assert.deepEqual(actual, expected);
    assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 10);
  });
}
for (const route of ["file", "async"] as const)
it(`exposes table paragraph alignment through ${route}`, async () => {
  assert.deepEqual(await convert(authored(), route), await convert(authored({whole: "", direct: "center"}), route));
});

for (const route of ["command", "sync"] as const) {
  const regions: [string, string, number[]][] = [
    ["wholeTable", 'w:val="0600"', [0, 1, 2, 3, 4, 5, 6, 7]],
    ["firstRow", 'w:val="0600" w:firstRow="1"', [0, 1]],
    ["firstRow", 'w:val="0620" w:firstRow="0"', []],
    ["lastRow", 'w:val="0640"', [6, 7]],
    ["firstCol", 'w:val="0680"', [0, 2, 4, 6]],
    ["lastCol", 'w:val="0700"', [1, 3, 5, 7]],
    ["band1Horz", 'w:val="0400"', [0, 1, 4, 5]],
    ["band2Horz", 'w:val="0400"', [2, 3, 6, 7]],
    ["band1Vert", 'w:val="0200"', [0, 2, 4, 6]],
    ["band2Vert", 'w:val="0200"', [1, 3, 5, 7]],
    ["nwCell", 'w:val="07E0"', [0]], ["neCell", 'w:val="07E0"', [1]],
    ["swCell", 'w:val="07E0"', [6]], ["seCell", 'w:val="07E0"', [7]]
  ];
  for (const [region, look, selected] of regions)
  it(`selects inherited ${region} paragraph alignment with ${look} (${route})`, async () => {
    const conditional = `<w:tblStylePr w:type="${region}">${jc("center")}</w:tblStylePr>`;
    const display = await convert(authored({whole: "left", conditional, look}), route);
    for (let cell = 0; cell < 8; cell++) {
      const glyphs = display.glyphs.slice(7 + cell * 4, 11 + cell * 4);
      const width = glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth - glyphs[0]!.matrix[4];
      const left = cell % 2 ? 192 : 72, cellWidth = cell % 2 ? 180 : 120;
      close(glyphs[0]!.matrix[4], left + (selected.includes(cell) ? (cellWidth - width) / 2 : 5.4), 0.002);
    }
    close(display.glyphs[0]!.matrix[4], 72, 0.002);
    close(display.glyphs.at(-5)!.matrix[4], 72, 0.002);
  });
  it(`keeps conditional resets, other tables and table block placement independent (${route})`, async () => {
    const conditional = `<w:tblStylePr w:type="firstRow">${jc("center")}</w:tblStylePr>`;
    const derived = `<w:tblStylePr w:type="firstRow">${jc("left")}</w:tblStylePr>`;
    const after = '<w:tbl><w:tblPr><w:jc w:val="right"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Neighbor</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    assert.deepEqual(await convert(authored({whole: "left", conditional, derived, after, look: 'w:firstRow="1"'}), route),
      await convert(authored({whole: "left", after, look: 'w:firstRow="1"'}), route));
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table paragraph alignment bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({whole: ""});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(" 12 Tf")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("alignment storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "alignment paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
