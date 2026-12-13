import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const plain = '<w:shd w:val="clear" w:fill="DCE6F1"/>';
const metadata = ['w:themeFill="accent1"', 'w:themeFill="accent1" w:themeFillTint="99"', 'w:themeFill="accent1" w:themeFillShade="80"', 'w:themeFill="accent1" w:themeFillTint="99" w:themeFillShade="80"'];
type Route = "sync" | "async" | "file" | "command";

async function document(shading: string, changed = false, conditional = false) {
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-cell-theme-rgb/plain.docx", import.meta.url))));
  let xml = new TextDecoder().decode(entries.get("word/document.xml")!).replace(plain, conditional ? "" : shading);
  if (conditional) {
    xml = xml.replace('w:firstRow="0"', 'w:firstRow="1"');
    entries.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="ParityConditional"><w:tblStylePr w:type="firstRow"><w:tcPr>${shading}</w:tcPr></w:tblStylePr></w:style></w:styles>`));
  }
  entries.set("word/document.xml", encode(xml));
  if (changed) entries.set("word/theme/theme1.xml", encode(new TextDecoder().decode(entries.get("word/theme/theme1.xml")!).replace('val="4F81BD"', 'val="CC3300"')));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = route === "file" || route === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "file", "async", "command"] as const) {
  it(`uses cached RGB independently of cell theme, tint and shade (${route})`, async () => {
    const control = await convert(await document(plain), route);
    assert.equal(control.exitCode, 0, control.stderr);
    const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    // Ten recorded Matbee LibreOffice WASM 2.7.2 controls all paint RGB(220,230,241).
    for (const changed of [false, true]) for (const attributes of ["", ...metadata]) {
      if ((route === "async" || route === "command") && (!changed || attributes !== metadata[3])) continue;
      const result = await convert(await document(`<w:shd w:val="clear" w:fill="DCE6F1" ${attributes}/>`, changed), route);
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output), page = pdf.getPage(0).evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      assert.deepEqual(page, baseline, "theme metadata preserves fill, neighboring cells, text, fonts and positions");
      const fills = page.paths.filter(path => path.fillColor);
      assert.equal(fills.length, 1);
      assert.deepEqual(Object.values(fills[0]!.fillColor!).map(channel => Math.round(channel * 255)), [220, 230, 241]);
      assert.deepEqual(fills[0]!.segments, [{kind: "rect", x: 90, y: 690, width: 120, height: 30}]);
      assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "R1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2");
      for (const [index, glyph] of page.glyphs.entries()) {
        assert.equal(glyph.fontSize, 12);
        assert.ok(Math.abs(glyph.matrix[4] - (95.1 + Math.floor(index / 4) % 2 * 120 + [0, 8.664, 15.336, 24][index % 4]!)) < 0.101);
        assert.ok(Math.abs(792 - glyph.baselineY - (88.25 + Math.floor(index / 8) * 30)) < 0.001);
      }
    }
  });

  if (route === "sync" || route === "file") it(`uses a second cached RGB in direct and enabled conditional cells (${route})`, async () => {
    for (const conditional of [false, true]) {
      const shade = '<w:shd w:fill="e1c2a3"';
      const control = await convert(await document(`${shade}/>`, true, conditional), route);
      assert.equal(control.exitCode, 0, control.stderr);
      for (const attributes of metadata) {
        const result = await convert(await document(`${shade} ${attributes}/>`, true, conditional), route);
        assert.equal(result.exitCode, 0, result.stderr);
        const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
        assert.deepEqual(page, PdfDocument.load(control.output).getPage(0).evaluateDisplayList());
        const fills = page.paths.filter(path => path.fillColor);
        assert.equal(fills.length, conditional ? 2 : 1);
        for (const fill of fills) assert.deepEqual(Object.values(fill.fillColor!).map(channel => Math.round(channel * 255)), [225, 194, 163]);
      }
    }
  });

  it(`preserves diagnostics and existing output for unsupported themed shading (${route})`, async () => {
    const cases = route === "async" || route === "command" ? ['w:val="clear"'] : [
      'w:val="clear"', 'w:val="clear" w:fill="auto"', 'w:val="clear" w:fill=""', 'w:val="clear" w:fill="12345G"',
      'w:val="clear" w:fill="1234567"', 'w:val="diagStripe" w:fill="DCE6F1"', 'w:val="solid" w:fill="DCE6F1"', 'w:val="pct50" w:fill="DCE6F1"'
    ];
    for (const attributes of cases) {
      const result = await convert(await document(`<w:shd ${attributes} ${metadata[3]}/>`), route);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("Unsupported DOCX cell shading"), result.stderr);
    }
  });
}

for (const failure of ["none", "input limit", "output limit", "cancel"] as const)
it(`keeps cached-theme cell fills bounded and atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = await document(`<w:shd w:val="clear" w:fill="DCE6F1" ${metadata[3]}/>`), previous = encode("previous PDF");
  const reason = new Error("cancel themed PDF"), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, opened = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    await this.prepare();
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "cancel") controller.abort(reason);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem, limits, signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") assert.equal((await operation).exitCode, 0);
    else await assert.rejects(async () => operation, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});
