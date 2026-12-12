import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (widths: number[], total = 5760, grid = true) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="${total}"/><w:tblLayout w:type="fixed"/></w:tblPr>${grid ? `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` : ""}${[["First Alpha", "First Beta"], ["Second Alpha", "Second Beta"]].map(row => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="atLeast"/></w:trPr>${row.map((text, index) => `<w:tc><w:tcPr><w:shd w:fill="FFFFFF"/><w:tcW w:type="dxa" w:w="${widths[index]}"/></w:tcPr>${paragraph(text)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${paragraph("After table")}</w:body></w:document>`)
});
const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number], valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = { stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }} };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
    await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
  const bytes = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (!valid) { assert.deepEqual(bytes, previous); return; }
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  return PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
}

for (const route of routes) for (const [widths, total, grid] of [
  [[2880, 2880], 5760, true], [[1440, 4320], 5760, true],
  [[1440, 4320], 5760, false], [[2880, 8640], 5760, true]
] as const) it(`preserves fixed DOCX table and column widths (${route}, ${widths}, grid=${grid})`, async () => {
  const display = (await convert(fixture([...widths], total, grid), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  const firstWidth = total / 20 * widths[0] / (widths[0] + widths[1]);
  assert.equal(text, firstWidth === 72 ? "First AlphaFirst BetaSecondAlphaSecond BetaAfter table" : "First AlphaFirst BetaSecond AlphaSecond BetaAfter table");
  for (const [label, x, y] of [["First Alpha", 59.4, 710.6], ["First Beta", 59.4 + firstWidth, 710.6], ["Second", 59.4, 688.6], ["Second Beta", 59.4 + firstWidth, 688.6]] as const) {
    const offset = text.indexOf(label);
    assert.equal(display.glyphs[offset]!.matrix[4], x);
    assert.equal(display.glyphs[offset]!.baselineY, y);
  }
  assert.equal(display.glyphs[text.indexOf("After table")]!.matrix[4], 54);
  // Explicit cell fills expose the four-inch table width without inventing borders.
  assert.deepEqual(display.paths.slice(0, 2).map(path => path.segments[0]), [
    {kind: "rect", x: 54, y: 698, width: firstWidth, height: 22},
    {kind: "rect", x: 54 + firstWidth, y: 698, width: 288 - firstWidth, height: 22}
  ]);
});

for (const route of routes) for (const widths of [[0, 5760], [-1, 5761], [NaN, 4320]])
it(`rejects invalid fixed widths without publishing (${route}, ${widths})`, async () => {
  await convert(fixture(widths), route, false);
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves fixed table source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture([1440, 4320]), previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel fixed table PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});
