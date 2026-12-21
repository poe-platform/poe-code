import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border-dotdotdash/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]; items: [string, number[], number[]][]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references) {
  it(`preserves body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border-dotdotdash/${reference.name}.docx`, import.meta.url)));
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
        assert.deepEqual(path.dashArray, [8, 2.5, 2.5, 2.5, 2.5, 2.5]);
        assert.equal(path.lineCap ?? 0, 0);
        assert.equal(path.dashPhase, 0);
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
const blue = '<w:bdr w:val="dotDotDash" w:sz="4" w:space="3" w:color="0000FF"/>';
function document(runs: string, styles = "", width = 432) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr>${runs}</w:p><w:sectPr><w:pgSz w:w="${(width + 180) * 20}" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encodeXml(styles)
  });
}
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
for (const route of ["command", "file", "async", "sync"] as const) {
  for (const source of ["defaults", "paragraph", "character"] as const) it(`inherits ${source} borders and resets them (${route})`, async () => {
    const styles = source === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${blue}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${source}" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${blue}</w:rPr></w:style><w:style w:type="${source}" w:styleId="Body"><w:name w:val="Body"/><w:basedOn w:val="Base"/></w:style>`;
    const style = source === "character" ? '<w:rStyle w:val="Body"/>' : "";
    const pdf = await convert(document(run("A", style) + run("B", style + '<w:bdr w:val="none"/>') + run("C", style + '<w:bdr w:val="nil"/>'), styles), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, 4);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABC");
  });

  it(`joins matching dash-dot-dot runs but separates single borders (${route})`, async () => {
    const solid = '<w:bdr w:val="single" w:sz="4" w:space="3" w:color="0000FF"/>';
    const pdf = await convert(document(run("A", blue) + run("B", blue + '<w:color w:val="FF0000"/>') + run("C", solid)), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABC");
    assert.equal(display.paths.length, 8);
    assert.equal(display.paths.filter(path => path.dashArray?.length).length, 4);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`keeps bordered source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-run-border-dotdotdash/body-border-more-dotDotDash-direct.docx", import.meta.url))), previous = encode("existing PDF");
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



for (const route of ["command", "sync"] as const)
for (const context of ["header", "footer", "footnote", "endnote"] as const) {
  it(`does not enable dash-dot-dot borders in ${context} (${route})`, async () => {
    const displays = [];
    for (const border of [blue, '<w:bdr w:val="none"/>']) {
      const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const story = context === "header" || context === "footer", note = context === "footnote" || context === "endnote";
      const paragraph = `<w:p>${run("Outside", note ? '<w:rStyle w:val="OutsideBorder"/>' : border)}</w:p>`;
      const body = `<w:p>${run("Body")}${note ? `<w:r><w:${context}Reference w:id="1"/></w:r>` : ""}</w:p>`;
      const parts: Record<string, Uint8Array> = {
        "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr>${story ? `<w:${context}Reference w:type="default" r:id="story"/>` : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
      };
      // Exercise inherited note borders alongside direct story borders.
      if (note) parts["word/styles.xml"] = encodeXml(`<w:style w:type="character" w:styleId="OutsideBorder"><w:name w:val="OutsideBorder"/><w:rPr>${border}</w:rPr></w:style>`);
      if (story || note) {
        const part = story ? `${context}.xml` : `${context}s.xml`;
        parts["word/_rels/document.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story ? context : `${context}s`}" Target="${part}"/></Relationships>`);
        parts[`word/${part}`] = encode(story ? `<w:${context === "header" ? "hdr" : "ftr"} xmlns:w="${namespace}">${paragraph}</w:${context === "header" ? "hdr" : "ftr"}>`
          : `<w:${context}s xmlns:w="${namespace}"><w:${context} w:id="1">${paragraph}</w:${context}></w:${context}s>`);
      }
      displays.push((await convert(createStoredZipArchive(parts), route)).getPage(0).evaluateDisplayList());
    }
    assert.ok(displays[0]!.glyphs.map(g => g.unicode).join("").includes("Outside"));
    const paths = displays[0]!.paths.filter(path => path.dashArray?.length);
    assert.equal(paths.length, 0);
    assert.deepEqual(displays[0], displays[1]);
    assert.equal(displays[1]!.paths.filter(path => path.dashArray?.length).length, 0);
  });
}

for (const route of ["command", "file", "async", "sync"] as const) {
  it(`keeps existing border styles distinct (${route})`, async () => {
    const styles = ["single", "double", "dotted", "dashed", "dotDotDash"];
    const pdf = await convert(document(styles.map(style => run("H", `<w:bdr w:val="${style}" w:sz="4" w:space="3" w:color="0000FF"/>`)).join("")), route);
    const paths = pdf.getPage(0).evaluateDisplayList().paths;
    assert.equal(paths.length, 24);
    const expected = [...Array(12).fill([]), ...Array(4).fill([0.5, 1]), ...Array(4).fill([8, 2.5]), ...Array(4).fill([8, 2.5, 2.5, 2.5, 2.5, 2.5])];
    paths.forEach((path, index) => assert.deepEqual(path.dashArray ?? [], expected[index]));
  });
  it(`does not enable dash-dot-dot table borders (${route})`, async () => {
    const displays = [];
    for (const border of [blue, '<w:bdr w:val="none"/>']) {
      const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:p>${run("Cell", border)}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
      displays.push((await convert(input, route)).getPage(0).evaluateDisplayList());
    }
    assert.deepEqual(displays[0], displays[1]);
  });
}
for (const route of ["command", "file"] as const)
for (const failure of ["storage", "output", "cancel"] as const) it(`preserves source and destination on ${failure} (${route})`, async () => {
  const input = document(run("Border", blue)), previous = encode("existing PDF");
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: failure === "storage" ? input.length + previous.length + 1 : 16 * 1024 * 1024});
  const controller = new AbortController(), args = ["--convert-to", "pdf", "/input.docx"];
  const io = {stdout: {async write() {}}, stderr: {async write() {}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel") controller.abort(); return fs.publish!(...args);}};
    const limits = failure === "output" ? {maxOutputBytes: 10} : {};
    if (route === "file") await assert.rejects(runSofficeFileCli(args, {filesystem, signal: controller.signal, limits, ...io}));
    else {
      await assert.rejects(async () => createSofficeCommand({limits}).execute({fs: filesystem, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io}));
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
it("keeps map source and destination on async cancellation", async () => {
  const input = document(run("Border", blue)), previous = encode("existing PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runSofficeCli(["--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
for (const route of ["async", "sync"] as const) it(`keeps map source and destination on invalid border (${route})`, async () => {
  const input = document(run("Border", '<w:bdr w:val="dotDotDash" w:space="32"/>')), previous = encode("existing PDF");
  const original = input.slice(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Invalid DOCX paragraph border space/);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});
