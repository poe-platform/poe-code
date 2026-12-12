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
const references = JSON.parse(await readFile(new URL("./fixtures/docx-run-border-double/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number; color: number[]}[];
  paths: {rect: number[]; width: number; color: number[]}[];
}[];
for (const route of ["command", "file", "async", "sync"] as const)
for (const reference of references) {
  it(`preserves body run border ${reference.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-run-border-double/${reference.name}.docx`, import.meta.url)));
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
    const bounds = display.paths.map(path => {
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
      assert.equal(path.strokeWidth, reference.paths[0]!.width);
      assert.equal(path.lineCap ?? 0, 0);
      assert.deepEqual(path.dashArray ?? [], []);
      const points = path.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y]] : []);
      return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    });
    assert.equal(bounds.length, reference.paths.length, "joined runs have two strokes per exterior edge");
    // Match each stroke independently, including the gap and the shorter inner edges.
    for (const path of reference.paths) {
      const index = bounds.findIndex(rect => rect.every((value, i) => Math.abs(value - path.rect[i]!) < 0.3));
      assert.notEqual(index, -1, `missing stroke ${path.rect}; actual: ${JSON.stringify(bounds)}`);
      bounds.splice(index, 1);
    }
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`keeps bordered source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-run-border-double/border-pattern-next-double-direct.docx", import.meta.url))), previous = encode("existing PDF");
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
for (const route of ["command", "sync"] as const) it(`joins double borders across colors but separates a single border of the same total width (${route})`, async () => {
  const run = (text: string, style: string, width: number, color: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:color w:val="${color}"/><w:bdr w:val="${style}" w:sz="${width}" w:space="3" w:color="0000FF"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("A", "double", 4, "FF0000")}${run("B", "double", 4, "000000")}${run("C", "single", 12, "000000")}</w:p></w:body></w:document>`)});
  const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABC");
  assert.equal(display.paths.length, 12);
  assert.equal(display.paths.filter(path => path.strokeWidth === 0.5).length, 8);
  assert.equal(display.paths.filter(path => path.strokeWidth === 1.5).length, 4);
});
