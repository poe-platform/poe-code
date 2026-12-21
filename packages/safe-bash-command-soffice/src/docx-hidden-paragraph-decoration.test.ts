import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function fixture(font: string, hidden: number | undefined, underline?: string, character = false, defaults?: number) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="P"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:pPr><w:r><w:rPr>${character ? '<w:rStyle w:val="C"/>' : ""}<w:vanish w:val="0"/>${underline ? `<w:u w:val="${underline}"/>` : ""}</w:rPr><w:t>Visible text</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${defaults === undefined ? "" : `<w:docDefaults><w:rPrDefault><w:rPr><w:vanish w:val="${defaults}"/></w:rPr></w:rPrDefault></w:docDefaults>`}<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/><w:sz w:val="24"/>${hidden === undefined ? "" : `<w:vanish w:val="${hidden}"/>`}</w:rPr></w:style><w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    output = await readFuseFile(fs, "/input.pdf");
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded Matbee LibreOffice WASM 2.7.2: hidden paragraph + visible run
// equals explicit dotted; explicit none suppresses it. Cross-renderer dotted
// geometry is separate: compare defaults to our own explicit paint here.
for (const route of ["command", "sync"] as const) for (const font of ["Arial", "Times New Roman"]) {
  it(`retains hidden paragraph decoration in ${font} (${route})`, async () => {
    const plain = await convert(fixture(font, 0), route);
    const dotted = await convert(fixture(font, 0, "dotted"), route);
    assert.ok(dotted.paths.length > plain.paths.length);
    assert.deepEqual(await convert(fixture(font, 1), route), dotted);
    for (const underline of ["none", "single", "dotted"]) {
      const actual = await convert(fixture(font, 1, underline), route);
      assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Visible text");
      assert.deepEqual(actual, await convert(fixture(font, 0, underline), route));
    }
    assert.deepEqual(await convert(fixture(font, undefined), route), plain);
    assert.deepEqual(await convert(fixture(font, undefined, undefined, true), route), plain);
  });
}
for (const route of ["file", "async"] as const) it(`retains hidden paragraph decoration through ${route}`, async () => {
  assert.deepEqual(await convert(fixture("Arial", 1), route), await convert(fixture("Arial", 0, "dotted"), "command"));
});
for (const route of ["command", "sync"] as const) it(`uses the paragraph override for hidden decoration (${route})`, async () => {
  for (const hidden of [0, 1]) {
    const input = fixture("Arial", hidden, undefined, false, 1);
    const control = fixture("Arial", hidden, hidden ? "dotted" : "none", false, 1);
    assert.deepEqual(await convert(input, route), await convert(control, route));
  }
});
