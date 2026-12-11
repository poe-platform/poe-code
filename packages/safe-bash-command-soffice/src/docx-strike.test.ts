import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

for (const mode of ["command", "libreoffice", "file", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode === "libreoffice" ? mode : "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const memory = mode === "sync" || mode === "async";
    const output = memory ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(memory ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`paints only the struck DOCX run (${mode})`, async () => {
    const result = await convert(document(`<w:p>${run("Before ")}${run("Target", "<w:strike/>")}${run(" After")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.extractText().trim(), "Before Target After");
    assert.equal(display.paths.length, 1);
    const path = display.paths[0]!, target = display.glyphs.slice(7, 13);
    assert.ok(path.strokeColor && path.strokeWidth > 0);
    const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
    assert.equal(points.length, 2);
    assert.ok(Math.abs(points[0]!.x - target[0]!.matrix[4]) < 0.001);
    assert.ok(Math.abs(points[1]!.x - display.glyphs[13]!.matrix[4]) < 0.001);
    assert.ok(points.every(p => p.y > target[0]!.baselineY + 2 && p.y < target[0]!.baselineY + 5));
  });

  it(`preserves mixed strikes, false values, wrapping, heading size and page boundaries (${mode})`, async () => {
    const cases = [
      ["Before ", "", false], ["Target", "<w:strike/>", true], [" After ", "", false],
      ...["0", "false", "off"].map(value => ["Reset ", `<w:strike w:val="${value}"/>`, false] as const),
      ...["1", "true", "on"].map(value => ["Enabled ", `<w:b/><w:i/><w:strike w:val="${value}"/>`, true] as const),
      ["café wrapped ".repeat(16), "<w:strike/><w:i/>", true], ["Large", '<w:strike/><w:sz w:val="48"/>', true], ["Small", '<w:strike/><w:sz w:val="16"/>', true],
      ["Super", '<w:strike/><w:vertAlign w:val="superscript"/>', true], ["Sub", '<w:strike/><w:vertAlign w:val="subscript"/>', true],
      ["DoubleOff", '<w:dstrike w:val="false"/>', false], ["End", "", false]
    ] as const;
    const result = await convert(document(`<w:p>${cases.map(([text, properties]) => run(text, properties)).join("")}</w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run("Heading", "<w:strike/>")}${run("Plain")}</w:p>` +
      '<w:p><w:r><w:rPr><w:strike/></w:rPr><w:t>PageOne</w:t><w:br w:type="page"/><w:t>PageTwo</w:t></w:r>' + run("Reset") + '</w:p>'));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    const expected = [...cases, ["Heading", "", true], ["Plain", "", false], ["PageOnePageTwo", "", true], ["Reset", "", false]] as const;
    const actual = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList()).flatMap(page =>
      page.glyphs.filter(g => g.unicode.trim()).map(g => {
        const middle = (g.bbox[0] + g.bbox[2]) / 2;
        const struck = page.paths.some(path => {
          const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
          return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle &&
            points.every(p => p.y > g.baselineY + g.fontSize * 0.2 && p.y < g.baselineY + g.fontSize * 0.4);
        });
        return [g.unicode, struck];
      }));
    assert.deepEqual(actual, expected.flatMap(([text, , struck]) => Array.from(text).filter(c => c.trim()).map(c => [c, struck])));
  });

  it(`keeps strike across spaces alongside underline and color (${mode})`, async () => {
    const result = await convert(document(`<w:p>${run("Before ")}${run("Two Words", '<w:strike/><w:u/><w:color w:val="FF0000"/>')}${run(" After")}</w:p>`));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const struck = page.paths.filter(path => path.segments.every(s => (s.kind === "move" || s.kind === "line") && s.y > 720));
    assert.equal(struck.length, 3, "both words and their separator have strike paths");
    assert.equal(page.paths.length, 6, "underline and strike both survive");
    for (const glyph of page.glyphs.slice(7, 16)) {
      const middle = (glyph.bbox[0] + glyph.bbox[2]) / 2;
      assert.ok(struck.some(path => {
        const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
        return points[0]!.x <= middle && points[1]!.x >= middle;
      }));
    }
    assert.deepEqual(struck[0]!.strokeColor, {r: 1, g: 0, b: 0});
    assert.deepEqual(struck[2]!.strokeColor, {r: 1, g: 0, b: 0});
  });

  for (const properties of ['<w:strike w:val="invalid"/>', '<w:dstrike/>'])
    it(`rejects unsupported DOCX strike atomically: ${properties} (${mode})`, async () => {
      const result = await convert(document(`<w:p>${run("Target", properties)}</w:p>`));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX strikethrough"), result.stderr);
    });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves struck DOCX source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", "<w:strike/>")}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel struck PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
