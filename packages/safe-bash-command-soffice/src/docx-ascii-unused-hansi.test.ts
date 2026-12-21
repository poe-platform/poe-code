import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { DocxRunFonts } from "./docx-run-font.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const paragraph = (text: string, ascii = "Arial", hAnsi = 'w:hAnsi="Unused Missing Font"') => `<w:p ${namespace}><w:r><w:rPr><w:rFonts w:ascii="${ascii}" ${hAnsi}/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document ${namespace}><w:body>${body}</w:body></w:document>`)});
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, failure?: "font" | "limit" | "cancel") {
  const original = input.slice(), previous = new TextEncoder().encode("existing PDF");
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    if (failure === "cancel") controller.abort();
    const operation = Promise.resolve().then(() => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? runSofficeCli(args, files)
      : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io})
      : createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
        command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...io
      }));
    if (failure === "limit" || failure === "cancel") await assert.rejects(operation, failure === "limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const result = await operation;
      if ("stderr" in result && typeof result.stderr === "string") stderr = result.stderr;
      assert.equal(result.exitCode, failure ? 1 : 0, stderr);
      if (failure) assert.ok(stderr.includes("DOCX run font"), stderr);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file", "async", "sync"] as const) {
  for (const placement of ["run", "paragraph-style", "table-style"]) it(`ignores unused hAnsi in supplied ${placement} documents (${route})`, async () => {
    let control: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]> | undefined;
    for (const variant of ["same", "absent", "different", "unknown"]) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/ascii-unused-hansi/${placement}-${variant}.docx`, import.meta.url)));
      const pdf = PdfDocument.load(await convert(input, route));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Plain ASCII 123".repeat(placement === "table-style" ? 8 : 1));
      assert.ok(display.glyphs.every(glyph => glyph.fontName?.endsWith("LiberationSans")));
      // Recorded LibreOffice WASM outputs are identical within each placement.
      if (control) assert.deepEqual(display, control, variant);
      else control = display;
    }
  });
  it(`rejects active unsupported ASCII and non-ASCII selections atomically (${route})`, async () => {
    for (const body of [paragraph("Plain ASCII", "Unknown Font", 'w:hAnsi="Arial"'), paragraph("caf&#233;"), paragraph("café", "Arial", 'w:hAnsi="Courier New"')])
      await convert(document(body), route, "font");
  });
}

it("selects ASCII fonts for buffered runs and paragraph metrics", () => {
  for (const hAnsi of ['w:hAnsi="Courier New"', 'w:hAnsi="Unused Missing Font"', 'w:hAnsiTheme="unresolved"']) {
    const p = parseXml(paragraph("Plain ASCII 123", "Arial", hAnsi));
    assert.equal(new DocxRunFonts().resolve(p, p.children[0]!).fontFamily, "Arial");
    const styles = parseXml(`<w:styles ${namespace}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" ${hAnsi}/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`);
    assert.equal(new DocxRunFonts(styles).resolve(p, p).fontFamily, "Arial");
  }
  const p = parseXml(paragraph("caf&#233;"));
  assert.throws(() => new DocxRunFonts().resolve(p, p.children[0]!).fontFamily, {message: "Unsupported DOCX run font family"});
});
it("ignores unresolved hAnsi themes only when unused", async () => {
  await convert(document(paragraph("ASCII", "Arial", 'w:hAnsiTheme="unresolved"')), "command");
  await convert(document(paragraph("café", "Arial", 'w:hAnsiTheme="unresolved"')), "command", "font");
});
for (const failure of ["limit", "cancel"] as const) it(`preserves ASCII input and output on ${failure}`, async () => {
  await convert(document(paragraph("Plain ASCII 123")), "command", failure);
});

for (const route of ["command", "file", "async", "sync"] as const)
it(`validates actually used inherited table font slots (${route})`, async () => {
  for (const text of ["ASCII", "caf&#233;"]) {
    const input = createStoredZipArchive({
      "word/styles.xml": new TextEncoder().encode(`<w:styles ${namespace}><w:style w:type="table" w:styleId="T"><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:tblStylePr w:type="firstRow"><w:rPr><w:rFonts w:hAnsi="Unused Missing Font"/></w:rPr></w:tblStylePr></w:style></w:styles>`),
      "word/document.xml": new TextEncoder().encode(`<w:document ${namespace}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="T"/><w:tblLook w:val="0620"/></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)
    });
    const output = await convert(input, route, text === "ASCII" ? undefined : "font");
    if (text === "ASCII") assert.ok(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.every(glyph => glyph.fontName === "LiberationSerif"));
  }
});
