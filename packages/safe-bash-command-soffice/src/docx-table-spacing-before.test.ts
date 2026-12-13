import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-spacing-before/spans.json" with {type: "json"};
import defaultCases from "./fixtures/docx-table-spacing-before/defaults/spans.json" with {type: "json"};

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
    const pdf = await PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.15, `${actual} != ${expected}`);
// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2).
for (const route of ["command", "sync"] as const)
for (const [name, expected] of Object.entries(cases))
it(`inherits table paragraph space-before with selection and direct resets: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-spacing-before/table-style-spacing-next-before-${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => s[0]).join(""));
  let index = 0;
  for (const [text, x, y] of expected) {
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (let offset = 0; offset < String(text).length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});

function authored({whole = "240", derived = "", normal = "", paragraph = "", direct = "", defaultBefore = "120"} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const spacing = (before: string) => before === "" ? "" : `<w:pPr><w:spacing w:before="${before}"/></w:pPr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook w:val="0600"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(() => `<w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr>${[0, 1].map(() => `<w:tc>${["Cell", "Next"].map(text => `<w:p><w:pPr>${paragraph ? '<w:pStyle w:val="Para"/>' : ""}${direct === "" ? "" : `<w:spacing w:before="${direct}"/>`}</w:pPr>${run(text)}</w:p>`).join("")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr><w:spacing ${defaultBefore === "" ? "" : `w:before="${defaultBefore}"`} w:after="40" w:line="240"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">${spacing(normal)}</w:style><w:style w:type="paragraph" w:styleId="ParaBase">${spacing(paragraph)}</w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="table" w:styleId="Base">${spacing(whole)}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const [label, options, before] of [
  ["derived document default over parent table style", {}, "120"],
  ["parent table style without a document default", {defaultBefore: ""}, "240"],
  ["explicit derived table spacing", {derived: '<w:pPr><w:spacing w:before="360"/></w:pPr>'}, "360"],
  ["derived table zero", {derived: '<w:pPr><w:spacing w:before="0"/></w:pPr>'}, "0"],
  ["independent spacing attributes", {derived: '<w:pPr><w:spacing w:after="40" w:line="240"/></w:pPr>'}, "120"],
  ["default paragraph style zero", {normal: "0"}, "0"],
  ["inherited paragraph style", {paragraph: "80"}, "80"],
  ["direct zero", {direct: "0"}, "0"],
  ["direct over paragraph style", {direct: "60", paragraph: "80"}, "60"],
  ["derived default over parent table zero", {whole: "0"}, "120"],
  ["absent table spacing", {whole: ""}, "120"]
] as const)
it(`resolves ${label}, preserves glyph metrics and surrounding paragraphs (${route})`, async () => {
  assert.deepEqual(await convert(authored(options), route), await convert(authored({...options, whole: "", derived: "", direct: before}), route));
});

for (const route of ["file", "async"] as const)
it(`exposes inherited paragraph space-before through ${route}`, async () => {
  assert.deepEqual(await convert(authored(), route), await convert(authored({whole: "", direct: "120"}), route));
});

// Each named style includes its own document defaults before following basedOn.
for (const [name, expected] of Object.entries(defaultCases))
for (const route of name === "table-spacing-composed-next-before-whole-basedon" ? ["command", "file", "async", "sync"] as const : ["command", "sync"] as const)
it(`seeds space-before document defaults per table style: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-spacing-before/defaults/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => s[0]).join(""));
  let index = 0;
  for (const [text, x, y] of expected) {
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (let offset = 0; offset < String(text).length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table paragraph space-before bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > 2048) {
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
