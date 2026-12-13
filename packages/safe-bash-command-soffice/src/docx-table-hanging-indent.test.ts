import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-hanging-indent/spans.json" with {type: "json"};

import { parseXml } from "@poe-code/safe-fs/xml";
import { docxParagraphProperties } from "./docx-paragraph-properties.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";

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
for (const [name, expected] of Object.entries(cases))
for (const route of name.startsWith("table-style-indent-next-hanging-") ? ["command", "file", "async", "sync"] as const : ["command", "sync"] as const)
it(`inherits table paragraph hanging indentation: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-hanging-indent/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => s[0]).join(""));
  let index = 0;
  for (const [text, x, y, size] of expected) {
    close(page.glyphs[index]!.matrix[4], Number(x));
    for (const clip of page.glyphs[index]!.clipPaths ?? []) for (const segment of "segments" in clip ? clip.segments : clip)
      if (segment.kind === "rect") assert.ok(segment.x <= page.glyphs[index]!.matrix[4], "clip includes the authored hanging prefix");
    for (let offset = 0; offset < String(text).length; offset++) {
      const glyph = page.glyphs[index++]!;
      close(792 - glyph.baselineY, Number(y));
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName, "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});

const spacing = (value: string) => `<w:pPr><w:ind w:hanging="${value}"/></w:pPr>`;
function authored({normal = "", paragraph = "", direct = "", alignment = "", derived = "", whole = "360", directFirst = "", defaults = "120", conditional = ""} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${["Alpha beta gamma delta epsilon zeta"].map(text => `<w:p><w:pPr>${alignment ? `<w:jc w:val="${alignment}"/>` : ""}${paragraph ? '<w:pStyle w:val="Para"/>' : ""}${directFirst ? `<w:ind w:firstLine="${directFirst}"/>` : direct ? `<w:ind w:hanging="${direct}"/>` : ""}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault>${defaults ? spacing(defaults) : ""}</w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">${normal ? spacing(normal) : ""}</w:style><w:style w:type="paragraph" w:styleId="ParaBase">${paragraph ? spacing(paragraph) : ""}</w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="table" w:styleId="Base">${conditional ? `<w:tblStylePr w:type="${conditional}">${spacing(whole)}</w:tblStylePr>` : whole ? spacing(whole) : ""}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived ? spacing(derived) : ""}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const options of [{}, {normal: "0"}, {normal: "240"}, {paragraph: "0"}, {paragraph: "480"}, {direct: "0"}, {direct: "600"}, {derived: "0"}, {derived: "720"}, {whole: ""}, {defaults: ""}, {defaults: "360"}, {defaults: "0", conditional: "firstRow"}, {defaults: "0", conditional: "wholeTable"}])
it(`preserves hanging indentation inheritance and resets ${JSON.stringify(options)} (${route})`, async () => {
  const expected = options.direct || options.paragraph || options.normal || options.derived || (options.conditional ? "360" : options.defaults === "" ? "360" : options.defaults ?? "120");
  assert.deepEqual(await convert(authored(options), route), await convert(authored({...options, direct: expected}), route));
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table paragraph hanging indentation bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored();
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
      if (failure === "storage") throw new Error("spacing storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "spacing paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

for (const route of ["command", "sync"] as const) {
  it(`moves only the first line exactly 18pt without clamping (${route})`, async () => {
    const plain = await convert(authored({whole: "0", defaults: ""}), route), hanging = await convert(authored({defaults: ""}), route);
    assert.equal(plain.glyphs[0]!.matrix[4] - hanging.glyphs[0]!.matrix[4], 18);
    const next = hanging.glyphs.find(g => g.baselineY !== hanging.glyphs[0]!.baselineY)!;
    assert.equal(next.matrix[4], plain.glyphs[0]!.matrix[4]);
    assert.equal(new Set(hanging.glyphs.map(g => g.baselineY)).size, 2);
    assert.deepEqual(await convert(authored({directFirst: "0"}), route), plain);
  });
}

for (const directNumbering of [false, true])
it(`keeps numbering and paragraph first-line precedence above table hanging (${directNumbering})`, () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const document = parseXml(`<w:document ${ns}><w:p><w:pPr>${directNumbering ? '<w:numPr><w:numId w:val="1"/></w:numPr>' : ''}</w:pPr></w:p></w:document>`);
  const styles = parseXml(`<w:styles ${ns}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:ind w:firstLine="120"/></w:pPr></w:style></w:styles>`);
  const level = parseXml(`<w:lvl ${ns}><w:pPr><w:ind w:hanging="240"/></w:pPr></w:lvl>`);
  const resolve = docxParagraphProperties(styles, document);
  const result = resolve(document.children[0]!, level, undefined, undefined, undefined, undefined, undefined, "360");
  assert.deepEqual(result.indent?.slice(1, 3), directNumbering ? [undefined, "240"] : ["120", undefined]);
});
