import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({"word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:rPr><w:color w:val="1A2647"/></w:rPr></w:style></w:styles>'), "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const mode of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`paints direct DOCX RGB runs and restores default colors (${mode})`, async () => {
    const runs = [
      ["Before ", "", [0, 0, 0]],
      ["Target", '<w:color w:val="FF0000"/>', [255, 0, 0]],
      [" After ", "", [0, 0, 0]],
      ["Green", '<w:b/><w:color w:val="00ff00"/>', [0, 255, 0]],
      ["Blue", '<w:i/><w:color w:val="0000FF"/>', [0, 0, 255]],
      ["Black", '<w:color w:val="000000"/>', [0, 0, 0]],
      ["Gray", '<w:color w:val="262626"/>', [38, 38, 38]],
      ["Auto", '<w:color w:val="auto"/>', [0, 0, 0]],
      [" wrapped café ".repeat(20), '<w:color w:val="aB12Cd"/>', [171, 18, 205]],
      ["Reset", "", [0, 0, 0]]
    ] as const;
    const body = `<w:p>${runs.map(([text, properties]) => run(text, properties)).join("")}</w:p>` +
      `<w:p>${run("RedEnd", '<w:color w:val="FF0000"/>')}</w:p><w:p>${run("NextParagraph")}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("RedHeading", '<w:color w:val="FF0000"/>')}${run("DefaultHeading")}${run("AutoHeading", '<w:color w:val="auto"/>')}</w:p>` +
      `<w:p><w:r><w:br w:type="page"/></w:r>${run("NextPage")}</w:p>`;
    const result = await convert(document(body));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    // The PDF interpreter resolves the actual paint state at each glyph.
    const glyphs = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs).flat().filter(g => g.unicode.trim());
    const expected = [...runs.map(([text, , color]) => [text, color] as const),
      ["RedEnd", [255, 0, 0]], ["NextParagraph", [0, 0, 0]], ["RedHeading", [255, 0, 0]],
      ["DefaultHeading", [26, 38, 71]], ["AutoHeading", [0, 0, 0]], ["NextPage", [0, 0, 0]]] as const;
    assert.deepEqual(glyphs.flatMap(g => Array.from(g.unicode).map(char => [char, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))])),
      expected.flatMap(([text, color]) => Array.from(text).filter(c => c.trim()).map(c => [c, color])));
    const green = glyphs.filter(g => g.color.g === 1);
    assert.ok(green.every(g => g.fontName === "Carlito-Bold"));
    assert.ok(glyphs.filter(g => g.color.b === 1).every(g => g.fontName === "Carlito-Italic"));
  });

  for (const attributes of ['w:val="red"', 'w:val="FFF"', 'w:val="FF0000FF"', 'w:val="GG0000"', '',
    'w:themeColor="accent1"', 'w:val="GG0000" w:themeTint="80"', 'w:val="FFF" w:themeShade="80"'])
    it(`rejects unsupported DOCX color ${attributes || "without value"} atomically (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run("Before")}${run("Target", `<w:color ${attributes}/>`)}${run("After")}</w:p>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX run color"), result.stderr);
    });

  it(`keeps one colored run across an explicit page break (${mode})`, async () => {
    const result = await convert(document('<w:p><w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>' + run("Reset") + '</w:p>'));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (const [index, red] of ["Before", "After"].entries()) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.equal(glyphs.filter(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0).map(g => g.unicode).join(""), red);
      assert.equal(glyphs.filter(g => g.color.r === 0).map(g => g.unicode).join(""), index ? "Reset" : "");
    }
  });

  it(`restores default paint before an uncolored separator (${mode})`, async () => {
    const result = await convert(document(`<w:p>${run("Before ")}${run("Target", '<w:color w:val="FF0000"/>')}${run(" After")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.filter(g => g.color.r === 1).map(g => g.unicode).join(""), "Target");
    assert.equal(glyphs.filter(g => g.color.r === 0).map(g => g.unicode).join(""), "Before  After");
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves colored DOCX source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", '<w:color w:val="FF0000"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel colored PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
