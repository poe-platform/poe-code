import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type Content = "empty" | "hidden" | "visible";
const section = (width: number, height: number, type = "nextPage", orientation = "") => `<w:sectPr><w:type w:val="${type}"/><w:pgSz w:w="${width * 20}" w:h="${height * 20}"${orientation ? ` w:orient="${orientation}"` : ""}/></w:sectPr>`;
const paragraph = (content: Content, label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr>${content === "empty" ? "" : `<w:r><w:rPr>${content === "hidden" ? "<w:vanish/>" : ""}</w:rPr><w:t>${label}</w:t></w:r>`}</w:p>`;
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>\n${body}\n</w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      let stderr = "";
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
}
// Recorded LibreOffice WASM 2.7.2: dimension-only continuous sections retain
// the current page; an explicit landscape transition starts a new page.
for (const route of ["command", "sync"] as const) {
  for (const [name, width, height, orientation] of [
    ["same", 612, 792, ""], ["narrow", 360, 792, ""], ["short", 612, 504, ""],
    ["smaller", 360, 504, ""], ["wider", 720, 792, ""], ["taller", 612, 900, ""],
    ["landscape", 792, 612, "landscape"]
  ] as const) for (const type of ["continuous", "nextPage"]) it(`lays out ${name} ${type} sections (${route})`, async () => {
    const pages = await convert(document(paragraph("visible", "FIRST", section(612, 792)) + paragraph("visible", "LAST") + section(width, height, type, orientation)), route);
    const flowing = type === "continuous" && !orientation;
    assert.deepEqual(pages.map(page => [page.width, page.height]), flowing ? [[612, 792]] : [[612, 792], [width, height]]);
    assert.deepEqual(pages.map(page => page.glyphs.map(glyph => glyph.unicode).join("")), flowing ? ["FIRSTLAST"] : ["FIRST", "LAST"]);
  });
  for (const type of ["continuous", "nextPage", "oddPage", "evenPage"]) for (const content of ["empty", "hidden", "visible"] as const) for (const wrapped of [false, true])
    it(`retains final page after ${type} ${content} section, wrapped=${wrapped} (${route})`, async () => {
      let middle = paragraph(content, "MIDDLE", section(360, 504, type));
      if (wrapped) middle = `<w:sdt><w:sdtContent>${middle}</w:sdtContent></w:sdt>`;
      const pages = await convert(document(paragraph("visible", "FIRST", section(612, 792)) + middle + paragraph("visible", "LAST") + section(216, 288)), route);
      const text = content === "visible" ? "MIDDLE" : "";
      assert.deepEqual(pages.map(page => [page.width, page.height]), type === "continuous" ? [[612, 792], [216, 288]] : [[612, 792], [360, 504], [216, 288]]);
      assert.deepEqual(pages.map(page => page.glyphs.map(glyph => glyph.unicode).join("")), type === "continuous" ? [`FIRST${text}`, "LAST"] : ["FIRST", text, "LAST"]);
    });
}
for (const route of ["file", "async"] as const) it(`keeps dimension-only continuous sections on the original page (${route})`, async () => {
  const pages = await convert(document(paragraph("visible", "FIRST", section(612, 792)) + paragraph("visible", "LAST") + section(360, 504, "continuous")), route);
  assert.deepEqual(pages.map(page => [page.width, page.height, page.glyphs.map(glyph => glyph.unicode).join("")]), [[612, 792, "FIRSTLAST"]]);
});
