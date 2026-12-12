import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const bar = (operand: string, properties = '<m:barPr><m:pos m:val="top"/></m:barPr>') =>
  `<m:bar>${properties}<m:e>${operand}</m:e></m:bar>`;
const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});
const supplied = new Uint8Array(readFileSync(new URL("./fixtures/math-overbar/input.docx", import.meta.url)));
const nested = `<m:f><m:num>${run("12345")}</m:num><m:den><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run("9")}</m:e></m:rad></m:den></m:f>`;

for (const mode of ["command", "sync", "async"] as const)
for (const operand of ["supplied", "long", "nested"] as const)
it(`renders a selectable overbar with operand-driven geometry (${mode}, ${operand})`, async () => {
  const input = operand === "supplied" ? supplied : archive(bar(operand === "long" ? run("123456789") : nested));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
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
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), operand === "supplied" ? "12" : operand === "long" ? "123456789" : "12345√9");
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.paths.length, operand === "nested" ? 3 : 1, "fraction and radical strokes survive");
    for (const [index, path] of display.paths.slice(0, -1).entries()) {
      assert.ok(Math.abs(path.strokeWidth - (index === 0 ? 0.4 : 0.6)) < 0.001, "radical overbar has its own font-sized thickness");
    }
    const overbar = display.paths.at(-1)!;
    assert.ok(overbar.strokeColor && overbar.strokeWidth > 0);
    const points = overbar.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
    assert.equal(points.length, 2);
    assert.equal(points[0]!.y, points[1]!.y);
    assert.ok(points[0]!.x <= Math.min(...display.glyphs.map(g => g.bbox[0])) + 0.61);
    assert.ok(points[1]!.x >= Math.max(...display.glyphs.map(g => g.bbox[2])) - 0.61);
    const inkTop = Math.max(...display.glyphs.flatMap(glyph => glyph.outline!.segments.flatMap(point => "y" in point ? [point.y] : [])));
    assert.ok(points[0]!.y - overbar.strokeWidth / 2 > inkTop, "bar clears the tallest painted operand");
    if (operand !== "nested") {
      // Attached LibreOffice WASM 24.8.8 reference: selectable 12, 11.955pt,
      // one 10.8pt-wide bar about 9.33pt above the text baseline.
      assert.ok(Math.abs(display.glyphs[0]!.fontSize - 11.955) < 0.1);
      // The long numeral extends its italic rectangle 0.15pt beyond its advance.
      assert.ok(Math.abs(points[1]!.x - points[0]!.x - (operand === "supplied" ? 10.8 : 52.95)) < 0.1);
      assert.ok(Math.abs(points[0]!.y - display.glyphs[0]!.baselineY - 9.33) < 0.1);
      assert.ok(Math.abs(overbar.strokeWidth - 0.397) < 0.02);
      if (operand === "supplied") {
        assert.ok(Math.abs(points[0]!.x - 90.6) < 0.1);
        assert.ok(Math.abs(792 - points[0]!.y - 73.6465) < 0.1, "reference bar placement");
        assert.ok(Math.abs(792 - display.glyphs[0]!.baselineY - 82.976) < 0.1, "reference operand baseline");
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["bottom", "unknown", "missing operand", "output limit", "cancel publication"] as const)
it(`preserves source and atomic output for overbar ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel overbar publication"));
    return backing.publish!(...args);
  }};
  const equation = failure === "missing operand" ? '<m:bar><m:barPr><m:pos m:val="top"/></m:barPr></m:bar>'
    : bar(run("12"), failure === "bottom" ? '<m:barPr><m:pos m:val="bot"/></m:barPr>'
      : failure === "unknown" ? '<m:barPr><m:unsupported/></m:barPr>' : undefined);
  const input = archive(equation), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    const convert = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output limit" || failure === "cancel publication") await assert.rejects(convert);
    else assert.equal((await convert()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await backing.destroy(); }
});
