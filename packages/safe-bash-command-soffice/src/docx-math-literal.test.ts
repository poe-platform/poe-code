import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string, properties = "") => `<m:r>${properties}<m:t xml:space="preserve">${text}</m:t></m:r>`;
const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  '<w:r><w:rPr><w:sz w:val="48"/><w:b/></w:rPr><w:t>Before</w:t></w:r>' +
  `<m:oMath>${equation}</m:oMath><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const) {
  for (const literal of [false, true]) it(`converts the supplied literal-text equation (${mode}, literal=${literal})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-literal-text/math-lit${literal ? 1 : 0}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
      assert.equal(pdf.extractText("raw").trim(), "x");
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.length, 1);
      assert.equal(glyphs[0]!.fontName, literal ? "LiberationSerif" : "LiberationSerif-Italic");
      assert.equal(glyphs[0]!.fontSize, 12);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally { await fs.destroy(); }
  });
}

for (const convert of [runSofficeCliSync, runSofficeCli]) {
  it(`distinguishes literal flags from variable and numeric controls (${convert.name})`, async () => {
    const settings = ["", "<m:rPr/>", ...["0", "false", "off", "1", "true", "on", undefined].map(value =>
      `<m:rPr><m:lit${value === undefined ? "" : ` m:val="${value}"`}/></m:rPr>`)];
    const input = archive(settings.map(properties => run("x2+", properties)).join("")), files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.extractText("raw").trim().replaceAll(" ", ""), "Before" + "x2+".repeat(settings.length) + "After");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const math = glyphs.slice(6, -5);
    assert.ok(math.every(glyph => glyph.fontSize === 12));
    for (let index = 0; index < settings.length; index++) {
      assert.equal(math[index * 3]!.fontName, index < 5 ? "LiberationSerif-Italic" : "LiberationSerif");
      assert.equal(math[index * 3 + 1]!.fontName, "LiberationSerif");
      assert.equal(math[index * 3 + 2]!.fontName, index < 5 ? "OpenSymbol" : "LiberationSerif");
    }
    assert.equal(glyphs[0]!.fontSize, 24);
    assert.deepEqual(files.get("/input.docx"), input);
  });

  it(`keeps formula tokens as searchable literal text (${convert.name})`, async () => {
    const text = 'sqrt {x} over y ^ 2 _ 3 + - = "quoted" %alpha';
    const input = archive(run(text, "<m:rPr><m:lit/></m:rPr>") + run("z"));
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!), display = pdf.getPage(0).evaluateDisplayList();
    assert.ok(pdf.extractText("raw").includes(text));
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), `Before${text}zAfter`);
    assert.equal(display.paths.length, 0, "literal operators do not create equation structures");
    const math = display.glyphs.slice(6, -5);
    assert.ok(math.slice(0, -1).every(glyph => glyph.fontName === "LiberationSerif" && glyph.fontSize === 12));
    assert.equal(math.at(-1)!.fontName, "LiberationSerif-Italic", "literal mode stays local to its run");
    assert.ok(math.every(glyph => glyph.baselineY === math[0]!.baselineY));
    assert.deepEqual(files.get("/input.docx"), input);
  });
}

for (const failure of ["output limit", "cancel publication", "unsupported property", "invalid literal flag", "text limit"] as const)
it(`preserves literal input and previous output on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel literal publication"));
    return backing.publish!(...args);
  }};
  const property = failure === "unsupported property" ? "<m:unsupported/>" : failure === "invalid literal flag" ? '<m:lit m:val="invalid"/>' : "<m:lit/>";
  const input = archive(run(failure === "text limit" ? "x".repeat(4097) : "sqrt {x} over y", `<m:rPr>${property}</m:rPr>`));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else assert.equal((await convert()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await backing.destroy(); }
});
