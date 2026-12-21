import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border-thick/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references) {
  it(`preserves thick body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border-thick/${reference.name}.docx`, import.meta.url)));
    const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    const bordered = reference.paths.length > 0;
    assert.equal(display.paths.length > 0, bordered, "authored thick border must paint");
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
      display.paths.forEach((path, index) => {
        const target = reference.paths[index]!;
        const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
        const rect = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
        rect.forEach((value, edge) => assert.ok(Math.abs(value - target.rect[edge]!) < 0.3, `side ${index} edge ${edge}: ${value} vs ${target.rect[edge]}`));
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.equal(path.strokeWidth, reference.paths[0]!.width);
        assert.ok(!path.dashArray?.length, "thick borders are solid");
        assert.equal(path.dashPhase ?? 0, 0);
        assert.equal(path.lineCap ?? 0, 0);
      });
      assert.equal(display.paths.filter(path => {const [a, b] = path.segments; return a && b && "x" in a && "x" in b && a.x === b.x;}).length, 2, "joined borders have only exterior vertical edges");
    }
  });
}
for (const route of ["command", "file"] as const)
for (const failure of ["output limit", "cancellation", "storage quota"] as const) it(`keeps bordered source and existing output on ${failure} (${route})`, async () => {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: failure === "storage quota" ? 64 * 1024 : 16 * 1024 * 1024}), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-run-border-thick/body-border-more-thick-direct.docx", import.meta.url))), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancellation") controller.abort(); return fs.publish!(...args);}};
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {filesystem, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs: filesystem, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    await assert.rejects(async () => operation, failure === "cancellation" ? {name: "AbortError"} : failure === "output limit" ? /Output byte limit exceeded/ : /quota/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const border = (style: string, size = 4) => `<w:bdr w:val="${style}" w:sz="${size}" w:space="3" w:color="0000FF"/>`;
function document(body: string, parts: Record<string, Uint8Array> = {}, section = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr>${section}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
    ...parts
  });
}
for (const route of ["command", "file", "async", "sync"] as const) {
  it(`joins split thick runs and preserves single/double/dotted/dashed borders (${route})`, async () => {
    const styles = ["thick", "single", "double", "dotted", "dashed"];
    const pdf = await convert(document(styles.map(style => `<w:p>${run("H", border(style))}${run("H", border(style) + '<w:color w:val="FF0000"/>')}</w:p>`).join("")), route);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "HH".repeat(5));
    assert.deepEqual(display.glyphs.map(g => g.color), styles.flatMap(() => [{r: 0, g: 0, b: 0}, {r: 1, g: 0, b: 0}]));
    assert.equal(display.paths.length, 24, "matching split runs share exterior edges");
    let offset = 0;
    for (const style of styles) {
      const count = style === "double" ? 8 : 4;
      for (const path of display.paths.slice(offset, offset + count)) {
        assert.equal(path.strokeWidth, style === "thick" ? 1 : 0.5);
        assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        assert.deepEqual(path.dashArray ?? [], style === "dotted" ? [0.5, 1] : style === "dashed" ? [8, 2.5] : []);
      }
      offset += count;
    }
  });
}
for (const route of ["command", "sync"] as const)
for (const context of ["table", "header", "footer", "footnote", "endnote"] as const) {
  it(`keeps thick borders outside ${context} scope (${route})`, async () => {
    const displays = [];
    for (const style of ["thick", "none"]) {
      const note = context === "footnote" || context === "endnote", story = context === "header" || context === "footer";
      const properties = '<w:rStyle w:val="OutsideBorder"/>';
      const paragraph = `<w:p>${run("Outside", properties)}</w:p>`;
      const body = context === "table" ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="8640"/></w:tblGrid><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>`
        : `<w:p>${run("Body")}${note ? `<w:r><w:${context}Reference w:id="1"/></w:r>` : ""}</w:p>`;
      const parts: Record<string, Uint8Array> = {
        "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="OutsideBorder"><w:name w:val="OutsideBorder"/><w:rPr>${border(style)}</w:rPr></w:style></w:styles>`)
      };
      if (note || story) {
        const part = story ? `${context}.xml` : `${context}s.xml`;
        parts["word/_rels/document.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${story ? context : `${context}s`}" Target="${part}"/></Relationships>`);
        parts[`word/${part}`] = encode(story ? `<w:${context === "header" ? "hdr" : "ftr"} xmlns:w="${namespace}">${paragraph}</w:${context === "header" ? "hdr" : "ftr"}>`
          : `<w:${context}s xmlns:w="${namespace}"><w:${context} w:id="1">${paragraph}</w:${context}></w:${context}s>`);
      }
      displays.push((await convert(document(body, parts, story ? `<w:${context}Reference w:type="default" r:id="story"/>` : ""), route)).getPage(0).evaluateDisplayList());
    }
    assert.ok(displays[0]!.glyphs.map(g => g.unicode).join("").includes("Outside"));
    assert.deepEqual(displays[0]!.paths, displays[1]!.paths);
    assert.deepEqual(displays[0]!.glyphs.map(g => [g.unicode, ...g.matrix]), displays[1]!.glyphs.map(g => [g.unicode, ...g.matrix]));
  });
}

for (const route of ["async", "sync"] as const) {
  it(`preserves source and output on invalid thick border (${route})`, async () => {
    const input = document(`<w:p>${run("H", border("thick", 97))}</w:p>`), original = input.slice(), previous = encode("existing PDF");
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), args = ["--convert-to", "pdf", "/input.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /border size/);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(files.get("/input.pdf"), previous);
  });
}
it("preserves the in-memory map when async thick-border conversion is cancelled", async () => {
  const input = document(`<w:p>${run("H", border("thick"))}</w:p>`), original = input.slice(), previous = encode("existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController();
  controller.abort();
  await assert.rejects(runSofficeCli(["--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal}), {name: "AbortError"});
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(files.get("/input.pdf"), previous);
});
for (const route of ["command", "sync"] as const) it(`retains maximum thick border width and padding in bounded storage (${route})`, async () => {
  const input = document(`<w:p>${run("H", '<w:bdr w:val="thick" w:sz="96" w:space="31" w:color="123456"/>')}</w:p>`);
  const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
  assert.equal(display.paths.length, 4);
  assert.ok(Math.abs(display.glyphs[0]!.matrix[4] - 145) < 0.1, "24pt stroke plus 31pt padding");
  for (const path of display.paths) {
    assert.equal(path.strokeWidth, 24);
    for (const [component, value] of Object.entries({r: 18, g: 52, b: 86}))
      assert.ok(Math.abs(path.strokeColor![component as "r" | "g" | "b"] - value / 255) < 0.000001);
  }
});
