import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-spacing-line/spans.json" with {type: "json"};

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
for (const [name, expected] of Object.entries(cases))
for (const route of !name.startsWith("followup-") ? ["command", "file", "async", "sync"] as const : ["command", "sync"] as const)
it(`inherits table paragraph line spacing with selection and direct resets: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-spacing-line/table-style-spacing-next-line-${name}.docx`, import.meta.url)));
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

function authored({whole = 'w:line="360" w:lineRule="auto"', derived = "", normal = "", paragraph = "", direct = ""} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const spacing = (attributes: string) => attributes === "" ? "" : `<w:pPr><w:spacing ${attributes}/></w:pPr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("Outside")}</w:p><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook w:val="0600"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(() => `<w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr>${[0, 1].map(() => `<w:tc>${["Cell", "Next"].map(text => `<w:p><w:pPr>${paragraph ? '<w:pStyle w:val="Para"/>' : ""}${direct === "" ? "" : `<w:spacing ${direct}/>`}</w:pPr>${run(text)}</w:p>`).join("")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p>${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="80" w:after="40"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal">${spacing(normal)}</w:style><w:style w:type="paragraph" w:styleId="ParaBase">${spacing(paragraph)}</w:style><w:style w:type="paragraph" w:styleId="Para"><w:basedOn w:val="ParaBase"/></w:style><w:style w:type="table" w:styleId="Base">${spacing(whole)}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${spacing(derived)}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
for (const [label, options, expected] of [
  ["inherited table style without competing line defaults", {}, 'w:line="360" w:lineRule="auto"'],
  ["derived table single spacing", {derived: 'w:line="240"'}, 'w:line="240" w:lineRule="auto"'],
  ["derived auto rule resets exact spacing", {whole: 'w:line="600" w:lineRule="exact"', derived: 'w:lineRule="auto"'}, 'w:line="240" w:lineRule="auto"'],
  ["derived rule inherits line value", {derived: 'w:lineRule="exact"'}, 'w:line="360" w:lineRule="exact"'],
  ["default paragraph style single spacing", {normal: 'w:line="240" w:lineRule="auto"'}, 'w:line="240" w:lineRule="auto"'],
  ["inherited paragraph style", {paragraph: 'w:line="480" w:lineRule="auto"'}, 'w:line="480" w:lineRule="auto"'],
  ["paragraph rule inherits table line value", {paragraph: 'w:lineRule="atLeast"'}, 'w:line="360" w:lineRule="atLeast"'],
  ["direct single spacing", {direct: 'w:line="240" w:lineRule="auto"'}, 'w:line="240" w:lineRule="auto"'],
  ["direct auto-only reset", {direct: 'w:lineRule="auto"'}, 'w:line="240" w:lineRule="auto"'],
  ["direct over paragraph style", {direct: 'w:line="300"', paragraph: 'w:line="480" w:lineRule="auto"'}, 'w:line="300" w:lineRule="auto"'],
  ["table exact spacing", {whole: 'w:line="600" w:lineRule="exact"'}, 'w:line="600" w:lineRule="exact"'],
  ["table minimum spacing", {whole: 'w:line="600" w:lineRule="atLeast"'}, 'w:line="600" w:lineRule="atLeast"'],
  ["absent table spacing", {whole: ""}, 'w:line="240" w:lineRule="auto"']
] as const)
it(`resolves ${label} without changing glyph metrics or surrounding paragraphs (${route})`, async () => {
  assert.deepEqual(await convert(authored(options), route), await convert(authored({...options, whole: "", derived: "", direct: expected}), route));
});

for (const route of ["file", "async"] as const)
it(`exposes inherited paragraph line spacing through ${route}`, async () => {
  assert.deepEqual(await convert(authored(), route), await convert(authored({whole: "", direct: 'w:line="360" w:lineRule="auto"'}), route));
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table paragraph line spacing bounded and atomic on ${failure} (${route})`, async t => {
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
