import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-table-style-direction/directions.json" with {type: "json"};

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
    const pdf = await PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 2.7.2 direction vectors use downward-positive Y.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [name, expected] of Object.entries(cases).filter(([name]) => route === "command" || route === "sync" || name === "tbRlV-resetV" || name === "btLr-reverse"))
it(`inherits selected table cell directions: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-direction/${name}.docx`, import.meta.url)));
  const page = await convert(input, route);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "A1B1A2B2");
  for (const [index, glyph] of page.glyphs.entries()) {
    // Keep our existing explicit lrTb reset; the pinned WASM importer ignores it.
    const direction = name.endsWith("-override") && index < 2 ? [1, 0] : expected[Math.floor(index / 2)]!;
    assert.ok(Math.abs(glyph.matrix[0] - direction[0]!) < 0.001);
    assert.ok(Math.abs(glyph.matrix[1] + direction[1]!) < 0.001);
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName, "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

function authored({whole = "", conditional = "tbRl", direct = "", look = 'w:val="0620"', derived = ""} = {}) {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const direction = (value: string) => value ? `<w:tcPr><w:textDirection w:val="${value}"/></w:tcPr>` : "";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>${["A", "B"].map(text => `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr><w:tc>${direction(direct)}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`).join("")}</w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="table" w:styleId="Base">${direction(whole)}<w:tblStylePr w:type="firstRow">${direction(conditional)}</w:tblStylePr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived ? `<w:tblStylePr w:type="firstRow">${direction(derived)}</w:tblStylePr>` : ""}</w:style></w:styles>`)
  });
}
for (const route of ["command", "sync"] as const)
it(`inherits base style direction and honors conditional resets and look flags (${route})`, async () => {
  for (const [options, expected] of [
    [{}, [-1, 0]],
    [{whole: "btLr"}, [-1, 1]],
    [{whole: "btLr", conditional: "lrTbV"}, [0, 1]],
    [{derived: "lrTbV"}, [0, 0]],
    [{derived: "btLr"}, [1, 0]],
    [{direct: "lrTbV"}, [0, 0]],
    [{look: 'w:val="0600" w:firstRow="true"'}, [-1, 0]],
    [{look: 'w:val="0620" w:firstRow="off"'}, [0, 0]]
  ] as const) {
    const page = await convert(authored(options), route);
    assert.deepEqual(page.glyphs.map(g => g.matrix[1]), expected);
  }
});
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps horizontal cell resets bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({direct: "lrTbV"});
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
