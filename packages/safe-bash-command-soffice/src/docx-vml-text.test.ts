import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-vml-text/recorded.json" with {type: "json"};

// Actual WASM exports with only the standalone VML fallback retained. Frame
// placement is separate; these checks cover content, paragraph admission and font.
for (const sample of recorded.cases)
for (const route of ["sync", "async", "file", "command"] as const)
it(`preserves standalone VML labels: ${sample.id} (${route})`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-vml-text/${sample.input}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sourceSha256);
  const original = Buffer.from(input), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), original), 0);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const label of ["BEFORE", "AFTER", "BODY SECOND", "BOX FIRST", "BOX SECOND"])
      assert.equal(text.split(label).length - 1, 1, `${label}: ${text}`);
    for (const label of ["BOX FIRST", "BOX SECOND"]) {
      const start = text.indexOf(label), run = glyphs.slice(start, start + label.length);
      assert.ok(run.every(glyph => glyph.fontName.split("+").at(-1) === sample.boxFont.name && glyph.fontSize === sample.boxFont.size));
      for (const glyph of run) assert.deepEqual(glyph.color, {r: 0, g: 0.4, b: 0.8});
    }
    const firstBox = glyphs[text.indexOf("BOX FIRST")]!, secondBox = glyphs[text.indexOf("BOX SECOND")]!;
    assert.ok(Math.abs(firstBox.baselineY - secondBox.baselineY - 13.8) < 0.01, String(firstBox.baselineY - secondBox.baselineY));
    if (route === "sync") {
      const lines = new Map<number, string>();
      for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.deepEqual([...lines.values()].sort(), [...sample.paragraphs].sort());
    }
  } finally {await fs.destroy();}
});

it("uses each VML paragraph's styles and spacing without inheriting the owning run", () => {
  const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const first = '<w:p><w:pPr><w:pStyle w:val="Box"/><w:spacing w:after="240"/></w:pPr><w:r><w:t>FIRST</w:t></w:r></w:p>';
  const second = '<w:p><w:pPr><w:ind w:left="720"/></w:pPr><w:r><w:rPr><w:i/><w:sz w:val="28"/><w:color w:val="0066CC"/></w:rPr><w:t>SECOND</w:t></w:r></w:p>';
  const pages = [true, false].map(boxed => {
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${word}" xmlns:v="urn:schemas-microsoft-com:vml"><w:body>${boxed
        ? `<w:p><w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr><w:t>BODY</w:t><w:pict><v:rect><v:textbox><w:txbxContent>${first}${second}</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>`
        : `<w:p><w:r><w:rPr><w:b/><w:sz w:val="48"/></w:rPr><w:t>BODY</w:t></w:r></w:p>${first}${second}`}<w:sectPr><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
      "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${word}"><w:style w:type="paragraph" w:styleId="Box"><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:rFonts w:ascii="Liberation Serif"/><w:sz w:val="20"/><w:color w:val="CC0000"/></w:rPr></w:style></w:styles>`)
    });
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  });
  assert.deepEqual(pages[0], pages[1]);
});

for (const fixture of ["original", "fallback-only", "distinct"])
it(`admits only the VML text from the existing ${fixture} compatibility control (sync)`, async () => {
  const input = await readFile(new URL(`./fixtures/alternate-content/${fixture}.docx`, import.meta.url));
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).getPage(0).extractText().trim(), fixture === "distinct" ? "FALLBACK MARKER" : "Datum plane");
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves VML source and destination on ${failure}`, async () => {
  const input = await readFile(new URL("./fixtures/docx-vml-text/page.docx", import.meta.url));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") controller.abort(new Error("cancel VML conversion"));
    const limits = failure === "input limit" ? {maxInputBytes: 8} : failure === "output limit" ? {maxOutputBytes: 8} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
