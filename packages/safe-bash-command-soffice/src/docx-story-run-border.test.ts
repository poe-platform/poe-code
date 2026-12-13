import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { DocxStoryLines } from "./docx-stories.js";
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
const references = (await Promise.all(["wasm.json", "composition-wasm.json", "dashed-wasm.json", "dotted-wasm.json"].map(async name =>
  JSON.parse(await readFile(new URL(`./fixtures/docx-story-run-border/${name}`, import.meta.url), "utf8"))
))).flat() as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]; dashes?: string; items?: [string, number[], number[]][]}[];
}[];
// All recorded geometry stays on the command route; other APIs keep representative
// size, padding, inheritance, script positioning, and border-style controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references.filter(value => route === "command" || {
  file: ["border-context-next-header-size12-pad3", "context-border-compose-footer-super",
    "border-style-context-header-dashed", "border-style-context-footer-dotted"],
  async: ["border-context-next-footer-size12-pad3", "context-border-compose-header-sub",
    "border-style-context-footer-dashed", "border-style-context-header-dotted"],
  sync: ["border-context-next-header-size8-pad0", "border-context-next-footer-size24-pad3",
    "border-context-next-header-inherited", "border-context-next-footer-reset",
    "context-border-compose-header-super", "context-border-compose-footer-sub",
    "border-context-expanded-header-dashed-thick", "border-context-expanded-footer-dotted-large"]
}[route].includes(value.name))) {
  it(`preserves story run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-run-border/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    const bordered = reference.paths.length > 0;
    assert.equal(display.paths.length > 0, bordered, "authored border must paint");
    const glyphs = display.glyphs.filter(g => g.unicode.trim()).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]), expected = reference.glyphs.filter(g => g.text.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const target = expected[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${index} ${target.text} x: ${glyph.matrix[4]} vs ${target.x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.06, `${index} ${target.text} y: ${792 - glyph.baselineY} vs ${target.y}`);
      assert.equal(glyph.fontSize, target.size);
      assert.deepEqual(glyph.color, {r: Math.round(target.color[0]! * 255) / 255, g: Math.round(target.color[1]! * 255) / 255, b: Math.round(target.color[2]! * 255) / 255});
    }
    if (bordered) {
      if (reference.paths[0]?.dashes !== undefined) assert.equal(display.paths.length, reference.paths.length);
      const coordinates = display.paths.flatMap((path, index) => {
        const target = reference.paths[index]!;
        assert.deepEqual(path.dashArray ?? [], target?.dashes === "[ 8 2.5 ] 0" ? [8, 2.5] : target?.dashes === "[ .5 1 ] 0" ? [0.5, 1] : []);
        assert.equal(path.dashPhase ?? 0, 0);
        assert.equal(path.lineCap ?? 0, 0);
        if (target?.items) {
          const endpoints = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
          const expected = target.items[0]!.slice(1) as number[][];
          endpoints.forEach((point, end) => point.forEach((value, axis) => assert.ok(Math.abs(value - expected[end]![axis]!) < 0.3, "border endpoints and direction")));
        }
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        return path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      });
      const actual = [Math.min(...coordinates.map(p => p[0]!)), Math.min(...coordinates.map(p => p[1]!)), Math.max(...coordinates.map(p => p[0]!)), Math.max(...coordinates.map(p => p[1]!))];
      const bounds = [Math.min(...reference.paths.map(p => p.rect[0]!)), Math.min(...reference.paths.map(p => p.rect[1]!)), Math.max(...reference.paths.map(p => p.rect[2]!)), Math.max(...reference.paths.map(p => p.rect[3]!))];
      actual.forEach((value, index) => assert.ok(Math.abs(value - bounds[index]!) < 0.3, `border bound ${index}: ${value} vs ${bounds[index]}`));
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, 2, "joined borders have only exterior vertical edges");
    }
  });
}
for (const kind of ["header", "footer"] as const)
for (const style of ["single", "dashed", "dotted"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} ${style} border conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-run-border/${style === "single" ? `context-border-compose-${kind}-super` : `border-style-context-${kind}-${style}`}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    await this.prepare(); // Exercise caller-owned spill even when the fixture fits in cache.
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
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
    else {
      const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
      if (style !== "single") {
        assert.equal(display.paths.length, 4);
        for (const path of display.paths) assert.deepEqual(path.dashArray, style === "dotted" ? [0.5, 1] : [8, 2.5]);
      } else {
        const edges = display.paths.flatMap(path => path.segments.flatMap(segment => "y" in segment ? [segment.y] : []));
        assert.ok(Math.abs(Math.max(...edges) - Math.min(...edges) - 20.75) < 0.01, "spilled script border retains source height");
        assert.equal(display.glyphs.find(glyph => glyph.unicode === "H")?.fontSize, 7);
      }
    }
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

it("bounds bordered glyphs wider than the available story width", () => {
  const lines = new DocxStoryLines(11, 792);
  assert.throws(() => lines.add("H", {size: 12, border: {color: "0000ff", width: 0.5, space: 3}}), /header\/footer has no usable text width/);
});

for (const [route, context, kind] of [
  ["command", "header", "footnote"], ["sync", "header", "endnote"],
  ["sync", "footer", "footnote"], ["command", "footer", "endnote"]
] as const) it(`preserves ${kind} markers beside dotted ${context} borders (${route})`, async () => {
  const displays = [];
  for (const border of ["single", "dotted"]) {
    const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", story = context === "header" ? "hdr" : "ftr";
    const input = createStoredZipArchive({
      "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:${context}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
      "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${context}" Target="${context}.xml"/><Relationship Id="note" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
      [`word/${context}.xml`]: encode(`<w:${story} xmlns:w="${namespace}"><w:p><w:r><w:rPr><w:bdr w:val="${border}" w:sz="4" w:space="3" w:color="0000FF"/></w:rPr><w:t>Story</w:t></w:r></w:p></w:${story}>`),
      [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>Note</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
    });
    displays.push((await convert(input, route)).getPage(0).evaluateDisplayList());
  }
  const [single, dotted] = displays;
  assert.ok(dotted!.glyphs.map(g => g.unicode).join("").includes(kind === "footnote" ? "Body11Note" : "BodyiiNote"));
  assert.deepEqual(dotted!.glyphs, single!.glyphs);
  const borders = dotted!.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(borders.length, 4);
  for (const path of borders) assert.deepEqual(path.dashArray, [0.5, 1]);
});
