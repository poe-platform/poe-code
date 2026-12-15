import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const hidden = '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET</w:t></w:r></w:p>';
function document(body: string, width: number, height: number, decorated = false) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}">${decorated ? '<w:background w:color="EEEEFF"/>' : ""}<w:body>${body}<w:sectPr><w:pgSz w:w="${width * 20}" w:h="${height * 20}"${width > height ? ' w:orient="landscape"' : ""}/>${decorated ? '<w:footerReference w:type="default" r:id="footer"/><w:pgNumType w:start="5" w:fmt="upperRoman"/><w:pgMar w:top="1000" w:bottom="1000" w:left="900" w:right="900" w:header="400" w:footer="400"/><w:pgBorders w:offsetFrom="page"><w:top w:val="single" w:sz="8" w:space="24"/></w:pgBorders>' : ""}</w:sectPr></w:body></w:document>`,
    ...(decorated ? {"word/settings.xml": `<w:settings xmlns:w="${w}"><w:displayBackgroundShape/></w:settings>`} : {}),
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="footer" Type="${r}/footer" Target="footer.xml"/></Relationships>`,
    "word/footer.xml": `<w:ftr xmlns:w="${w}"><w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>999</w:t></w:r></w:fldSimple></w:p></w:ftr>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
async function convert(input: Uint8Array, route: "command" | "file" | "sync" | "async") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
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
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}
// Recorded LibreOffice WASM 2.7.2: hidden-only bodies match a single empty
// paragraph, including nondefault page sizes; hidden text paints no glyphs.
for (const [width, height] of [[612, 792], [792, 612], [360, 504]] as const) {
  for (const [name, body] of [["one hidden paragraph", hidden], ["two hidden paragraphs", hidden + hidden], ["empty paragraph", "<w:p/>"], ["hidden then empty", hidden + "<w:p/>"], ["empty then hidden", "<w:p/>" + hidden]] as const) {
    it(`exports a blank ${width}x${height} page for ${name}`, async () => {
      const actual = await convert(document(body, width, height), "command");
      assert.equal(actual.width, width); assert.equal(actual.height, height);
      assert.deepEqual(actual.glyphs, []);
      assert.deepEqual(actual, await convert(document("<w:p/>", width, height), "command"));
    });
  }
}
for (const route of ["command", "file", "sync", "async"] as const) {
  it(`preserves empty-body section decorations and numbering (${route})`, async () => {
    const actual = await convert(document(hidden, 360, 504, true), route);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "V");
    assert.deepEqual(actual, await convert(document("<w:p/>", 360, 504, true), route));
  });
}
