import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
type Content = "empty" | "hidden" | "visible";
const section = (width: number, height: number) => `<w:sectPr><w:pgSz w:w="${width * 20}" w:h="${height * 20}"/></w:sectPr>`;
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
// Recorded LibreOffice WASM 2.7.2: all 18 combinations retain both sections,
// including blank hidden-only sections and a differently sized second page.
for (const route of ["command", "sync"] as const) {
  for (const first of ["empty", "hidden", "visible"] as const) for (const last of ["empty", "hidden", "visible"] as const) {
    for (const [width, height] of [[612, 792], [360, 504]] as const) it(`retains ${first}/${last} section pages at ${width}x${height} (${route})`, async () => {
      const pages = await convert(document(paragraph(first, "FIRST", section(612, 792)) + paragraph(last, "LAST") + section(width, height)), route);
      assert.deepEqual(pages.map(page => [page.width, page.height]), [[612, 792], [width, height]]);
      assert.deepEqual(pages.map(page => page.glyphs.map(glyph => glyph.unicode).join("")), [first === "visible" ? "FIRST" : "", last === "visible" ? "LAST" : ""]);
    });
  }
}
for (const route of ["command", "file", "sync", "async"] as const) {
  it(`collapses ordinary hidden paragraphs around retained section boundaries (${route})`, async () => {
    const first = paragraph("hidden", "FIRST", section(612, 792)), last = paragraph("visible", "LAST");
    const hidden = paragraph("hidden", "SECRET"), final = section(360, 504);
    assert.deepEqual(await convert(document(hidden + first + hidden + last + hidden + final), route),
      await convert(document(paragraph("empty", "", section(612, 792)) + last + final), route));
  });
  it(`retains one anchor for a trailing section containing several hidden paragraphs (${route})`, async () => {
    const first = paragraph("visible", "FIRST", section(612, 792)), final = section(360, 504);
    assert.deepEqual(await convert(document(first + paragraph("hidden", "SECRET").repeat(3) + final), route),
      await convert(document(first + paragraph("empty", "") + final), route));
  });
}

for (const route of ["command", "sync"] as const) it(`retains a hidden middle section inside a content control (${route})`, async () => {
  const first = paragraph("visible", "FIRST", section(612, 792));
  const middle = paragraph("hidden", "SECRET", section(360, 504));
  const last = paragraph("visible", "LAST") + section(216, 288);
  const pages = await convert(document(first + `<w:sdt><w:sdtContent>${middle}</w:sdtContent></w:sdt>` + last), route);
  assert.deepEqual(pages.map(page => [page.width, page.height]), [[612, 792], [360, 504], [216, 288]]);
  assert.deepEqual(pages.map(page => page.glyphs.map(glyph => glyph.unicode).join("")), ["FIRST", "", "LAST"]);
});
