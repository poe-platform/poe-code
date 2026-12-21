import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border-dotdash/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]; items: [string, number[], number[]][]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || value.name.endsWith("-direct"))) {
  it(`preserves body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border-dotdash/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    const bordered = reference.paths.length > 0;
    assert.equal(display.paths.length > 0, bordered, "authored border must paint");
    const glyphs = display.glyphs.filter(g => g.unicode.trim()), expected = reference.glyphs.filter(g => g.text.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
      assert.equal(glyph.fontSize, target.size);
      assert.deepEqual(glyph.color, {r: Math.round(target.color[0]! * 255) / 255, g: Math.round(target.color[1]! * 255) / 255, b: Math.round(target.color[2]! * 255) / 255});
    }
    if (bordered) {
      assert.equal(display.paths.length, reference.paths.length);
      const coordinates = display.paths.flatMap((path, index) => {
        const endpoints = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
        const expectedEndpoints = reference.paths[index]!.items[0]!.slice(1) as number[][];
        endpoints.forEach((point, end) => point.forEach((value, axis) => assert.ok(Math.abs(value - expectedEndpoints[end]![axis]!) < 0.3, "border endpoints and dash direction match WASM")));
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        assert.deepEqual(path.dashArray, [8, 2.5, 2.5, 2.5]);
        assert.equal(path.lineCap ?? 0, 0);
        assert.equal(path.dashPhase ?? 0, 0);
        return path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      });
      const actual = [Math.min(...coordinates.map(p => p[0]!)), Math.min(...coordinates.map(p => p[1]!)), Math.max(...coordinates.map(p => p[0]!)), Math.max(...coordinates.map(p => p[1]!))];
      const bounds = [Math.min(...reference.paths.map(p => p.rect[0]!)), Math.min(...reference.paths.map(p => p.rect[1]!)), Math.max(...reference.paths.map(p => p.rect[2]!)), Math.max(...reference.paths.map(p => p.rect[3]!))];
      actual.forEach((value, index) => assert.ok(Math.abs(value - bounds[index]!) < 0.3, `border bound ${index}: ${value} vs ${bounds[index]}`));
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, 2, "joined borders have only exterior vertical edges");
    }
  });
}

const encode = (text: string) => new TextEncoder().encode(text);
const encodeXml = (text: string) => encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${text}</w:styles>`);
const blue = '<w:bdr w:val="dotDash" w:sz="4" w:space="3" w:color="0000FF"/>';
function document(runs: string, styles = "", width = 432) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr>${runs}</w:p><w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encodeXml(styles)
  });
}
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
for (const route of ["command", "sync"] as const) {
  for (const source of ["defaults", "paragraph", "character"] as const) it(`inherits ${source} borders and resets them (${route})`, async () => {
    const styles = source === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${blue}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${source}" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${blue}</w:rPr></w:style><w:style w:type="${source}" w:styleId="Body"><w:name w:val="Body"/><w:basedOn w:val="Base"/></w:style>`;
    const style = source === "character" ? '<w:rStyle w:val="Body"/>' : "";
    const pdf = await convert(document(run("A", style) + run("B", style + '<w:bdr w:val="none"/>') + run("C", style + '<w:bdr w:val="nil"/>'), styles), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, 4);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABC");
  });

  it(`joins matching dash-dot runs and preserves other border styles (${route})`, async () => {
    const controls = ["single", "double", "dotted", "dashed", "dotDotDash"];
    const pdf = await convert(document(run("A", blue) + run("B", blue + '<w:color w:val="FF0000"/>') + controls.map((style, index) =>
      run(String.fromCharCode(67 + index), `<w:bdr w:val="${style}" w:sz="4" w:space="3" w:color="0000FF"/>`)).join("")), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCDEFG");
    assert.equal(display.paths.length, 28, "split paint runs share one exterior border");
    const patterns = [[8, 2.5, 2.5, 2.5], [], [], [], [0.5, 1], [8, 2.5], [8, 2.5, 2.5, 2.5, 2.5, 2.5]];
    display.paths.forEach((path, index) => {
      assert.deepEqual(path.dashArray ?? [], patterns[Math.floor(index / 4)]);
      assert.equal(path.strokeWidth, 0.5);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    });
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps dash-dot border conversion bounded and atomic (${route}, ${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-run-border-dotdash/body-border-more-dotDash-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("[8 2.5 2.5 2.5] 0 d")) {
      // Exercise caller-owned backing even when this fixture fits in the cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("dash-dot border storage failed");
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
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = Promise.resolve(route === "file" ? runSofficeFileCli(args, {filesystem, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs: filesystem, signal: controller.signal, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args), stdin: toByteSource(""), ...io}));
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "dash-dot border paint was reached");
      assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    else {
      const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
      const borders = display.paths.filter(path => path.strokeColor?.b === 1);
      assert.equal(borders.length, 4);
      for (const border of borders) assert.deepEqual(border.dashArray, [8, 2.5, 2.5, 2.5]);
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
for (const scope of ["table", "header", "footer", "footnote", "endnote"] as const)
it(`keeps inherited dash-dot borders out of ${scope} layout (${route})`, async () => {
  const displays = [];
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  for (const properties of ["", blue]) {
    const target = run("Target", '<w:rStyle w:val="Border"/>');
    const parts: Record<string, Uint8Array> = {
      "word/styles.xml": encodeXml(`<w:style w:type="character" w:styleId="Border"><w:name w:val="Border"/><w:rPr>${properties}</w:rPr></w:style>`)
    };
    let body = "", section = "";
    if (scope === "table") body = `<w:tbl><w:tblPr><w:tblW w:w="8640" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="8640" w:type="dxa"/></w:tcPr><w:p>${target}</w:p></w:tc></w:tr></w:tbl>`;
    else {
      const story = scope === "header" || scope === "footer";
      body = `<w:p>${run("Body")}${story ? "" : `<w:r><w:${scope}Reference w:id="1"/></w:r>`}</w:p>`;
      const part = story ? scope : `${scope}s`;
      if (story) section = `<w:${scope}Reference w:type="default" r:id="related"/>`;
      parts["word/_rels/document.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="related" Type="${relationships}/${part}" Target="${part}.xml"/></Relationships>`);
      parts[`word/${part}.xml`] = encode(story
        ? `<w:${scope === "header" ? "hdr" : "ftr"} xmlns:w="${namespace}"><w:p>${target}</w:p></w:${scope === "header" ? "hdr" : "ftr"}>`
        : `<w:${part} xmlns:w="${namespace}"><w:${scope} w:id="1"><w:p><w:r><w:${scope}Ref/></w:r>${target}</w:p></w:${scope}></w:${part}>`);
    }
    parts["word/document.xml"] = encode(`<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body>${body}<w:sectPr>${section}</w:sectPr></w:body></w:document>`);
    displays.push((await convert(createStoredZipArchive(parts), route)).getPage(0).evaluateDisplayList());
  }
  assert.ok(displays[1]!.glyphs.map(g => g.unicode).join("").includes("Target"));
  assert.deepEqual(displays[1]!.glyphs, displays[0]!.glyphs, "unsupported scope must not reserve border padding");
  assert.deepEqual(displays[1]!.paths, displays[0]!.paths, "unsupported scope must not paint borders");
});

for (const failure of ["cancellation", "storage"] as const)
it(`keeps async map source and output on dash-dot ${failure}`, async t => {
  const input = document(run("Target", blue)), previous = encode("existing PDF"), controller = new AbortController();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), write = PagedStorage.prototype.write;
  let painted = false;
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("[8 2.5 2.5 2.5] 0 d")) {
      painted = true;
      if (failure === "cancellation") controller.abort();
      else throw new Error("dash-dot storage failure");
    }
    return write.call(this, position, bytes);
  });
  const operation = runSofficeCli(["--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal});
  if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
  else assert.equal((await operation).exitCode, 1);
  assert.ok(painted);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});

it("keeps sync map source and output when saving a dash-dot PDF fails", t => {
  const input = document(run("Target", blue)), original = input.slice(), previous = encode("existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  let painted = false;
  t.mock.method(PdfDocument.prototype, "save", function (this: PdfDocument) {
    painted = this.getPage(0).evaluateDisplayList().paths.some(path => path.dashArray?.length === 4);
    throw new Error("PDF save failure");
  });
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(painted);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});
