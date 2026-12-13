import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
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
// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
// Composition font sizes undo the reference inspector's horizontal-scale factor;
// the authored vertical size remains 12pt in the half/wide controls.
const references = [...JSON.parse(await readFile(new URL("./fixtures/docx-table-run-border/dashed-wasm.json", import.meta.url), "utf8")),
  ...JSON.parse(await readFile(new URL("./fixtures/docx-table-run-border/wasm.json", import.meta.url), "utf8")),
  ...JSON.parse(await readFile(new URL("./fixtures/docx-table-run-border/composition-wasm.json", import.meta.url), "utf8")),
  ...JSON.parse(await readFile(new URL("./fixtures/docx-table-run-border/dotted-wasm.json", import.meta.url), "utf8"))] as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]; dash?: number[]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || route === "sync" || value.name.endsWith("size12-pad3") || value.name.startsWith("context-border-compose") || value.name.includes("dashed") || value.name.includes("dotted") || value.name.startsWith("border-style-context-table"))) {
  it(`preserves table run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-run-border/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    const bordered = reference.paths.length > 0;
    assert.equal(display.paths.length > 0, bordered, "authored border must paint");
    const glyphs = display.glyphs.filter(g => g.unicode.trim()), expected = reference.glyphs.filter(g => g.text.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      // The sync renderer already places this table 11pt lower and retains
      // its separate 3pt after-table gap. Keep those unrelated origins intact.
      const originOffset = route === "sync" ? (index >= expected.findIndex(g => g.text === "S") ? 14 : 11) : 0;
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - originOffset - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
      assert.ok(Math.abs(glyph.fontSize / glyph.matrix[0] - target.size) < 0.01, "unscaled font size");
      assert.deepEqual(glyph.color, {r: Math.round(target.color[0]! * 255) / 255, g: Math.round(target.color[1]! * 255) / 255, b: Math.round(target.color[2]! * 255) / 255});
    }
    if (bordered) {
      if (reference.paths[0]!.dash) assert.equal(display.paths.length, reference.paths.length);
      const coordinates = display.paths.flatMap((path, index) => {
        assert.deepEqual(path.dashArray ?? [], reference.paths[0]!.dash ?? []);
        assert.equal(path.dashPhase ?? 0, 0);
        assert.equal(path.lineCap ?? 0, 0);
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y - (route === "sync" ? 11 : 0)]] : []);
        if (reference.paths[0]!.dash) {
          const rect = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
          rect.forEach((value, edge) => assert.ok(Math.abs(value - reference.paths[index]!.rect[edge]!) < 0.3, `border side ${index} edge ${edge}`));
        }
        return points;
      });
      const actual = [Math.min(...coordinates.map(p => p[0]!)), Math.min(...coordinates.map(p => p[1]!)), Math.max(...coordinates.map(p => p[0]!)), Math.max(...coordinates.map(p => p[1]!))];
      const bounds = [Math.min(...reference.paths.map(p => p.rect[0]!)), Math.min(...reference.paths.map(p => p.rect[1]!)), Math.max(...reference.paths.map(p => p.rect[2]!)), Math.max(...reference.paths.map(p => p.rect[3]!))];
      actual.forEach((value, index) => assert.ok(Math.abs(value - bounds[index]!) < 0.3, `border bound ${index}: ${value} vs ${bounds[index]}`));
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, 2, "joined borders have only exterior vertical edges");
    }
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps bordered source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-run-border/border-context-next-table-size12-pad3.docx", import.meta.url))), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: {...fs, async publish(...args) {if (failure === "cancellation") controller.abort(); return fs.publish!(...args);}}, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const style of ["dotted", "dashed"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${style} table border conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-run-border/border-style-context-table-${style}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "border paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const style of ["dotted", "dashed"] as const)
for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const) it(`preserves ${kind} markers beside ${style} table borders (${route})`, async () => {
  const displays = [];
  for (const border of ["single", style]) {
    const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:tbl><w:tblPr><w:tblBorders/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:rPr><w:bdr w:val="${border}" w:sz="4" w:space="3" w:color="0000FF"/></w:rPr><w:t>Table</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="note" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
      [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>Note</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
    });
    displays.push((await convert(input, route)).getPage(0).evaluateDisplayList());
  }
  const [single, dotted] = displays;
  assert.equal(dotted!.glyphs.map(g => g.unicode).join(""), kind === "footnote" ? "TableBody11Note" : "TableBodyiiNote");
  assert.deepEqual(dotted!.glyphs, single!.glyphs);
  const borders = dotted!.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(borders.length, 4);
  for (const path of borders) assert.deepEqual(path.dashArray, style === "dashed" ? [8, 2.5] : [0.5, 1]);
});
