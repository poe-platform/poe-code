import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-style-cell-left/spans.json" with {type: "json"};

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
for (const route of ["command", "sync", "file", "async"] as const)
for (const [name, expected] of Object.entries(cases))
it(`inherits table cell left padding with selection and direct resets: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-cell-left/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.paths.length, 0);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), expected.map(s => String(s[0]).trimEnd()).join(""));
  let index = 0;
  for (const [rawText, x, y] of expected) {
    const text = String(rawText).trimEnd();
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

function authored({region = "", parent = "360", derived = "", direct = "", right = "", table = "", enabled = true} = {}) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const margins = (left: string, right = "") => `<w:tcPr><w:tcMar>${left ? `<w:left w:w="${left}"/>` : ""}${right ? `<w:right w:w="${right}"/>` : ""}</w:tcMar></w:tcPr>`;
  const styled = (left: string) => region ? `<w:tblStylePr w:type="${region}">${margins(left)}</w:tblStylePr>` : margins(left);
  const paragraph = '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Alpha beta gamma delta epsilon zeta</w:t></w:r></w:p>';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook w:val="${enabled ? "0620" : "0600"}"/><w:tblCellMar>${table ? `<w:left w:w="${table}"/>` : ""}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(() => `<w:tr>${[0, 1].map(() => `<w:tc>${margins(direct, right)}${paragraph}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="Base">${styled(parent)}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${styled(derived)}</w:style></w:styles>`)
  });
}

for (const route of ["command", "sync"] as const)
it(`preserves per-edge overrides through basedOn table cell padding (${route})`, async () => {
  for (const [label, options, expected] of [
    ["whole inherited", {}, "360"],
    ["wholeTable region inherited", {region: "wholeTable"}, "360"],
    ["derived overrides parent", {derived: "180"}, "180"],
    ["derived zero overrides parent", {derived: "0"}, "0"],
    ["direct zero overrides style", {direct: "0"}, "0"],
    ["direct positive overrides style", {direct: "240"}, "240"],
    ["unrelated direct edge preserves left", {right: "240"}, "360"],
    ["cell style overrides table default", {table: "108"}, "360"],
    ["table default without cell style", {parent: "", table: "240"}, "240"],
    ["disabled inherited conditional", {region: "firstRow", enabled: false}, "108"]
  ] as const) {
    const page = await convert(authored(options), route);
    const control = await convert(authored({...options, parent: "", derived: "", direct: expected}), route);
    assert.deepEqual(page, control, label);
  }
  const inherited = await convert(authored({region: "firstRow"}), route);
  assert.deepEqual(inherited, await convert(authored({region: "firstRow", parent: "", derived: "360"}), route));
  assert.notDeepEqual(inherited, await convert(authored({region: "firstRow", enabled: false}), route));
});
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table style left cell padding bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({region: "firstRow"});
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
