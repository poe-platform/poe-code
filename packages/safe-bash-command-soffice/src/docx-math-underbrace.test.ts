import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { docxMathBox } from "./docx-math.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const bar = (operand: string, properties = '<m:groupChrPr><m:chr m:val="&#9183;"/><m:pos m:val="bot"/></m:groupChrPr>') =>
  `<m:groupChr>${properties}<m:e>${operand}</m:e></m:groupChr>`;
const archive = (equation: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
  `<m:oMath>${equation}</m:oMath></w:p></w:body></w:document>`)});
const supplied = new Uint8Array(readFileSync(new URL("./fixtures/math-underbrace.docx", import.meta.url)));
const nested = `<m:f><m:num>${run("12345")}</m:num><m:den><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${run("9")}</m:e></m:rad></m:den></m:f>`;

for (const mode of ["command", "sync", "async"] as const)
for (const operand of ["supplied", "long", "nested"] as const)
it(`renders a selectable underbrace with operand-driven geometry (${mode}, ${operand})`, async () => {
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
    assert.equal(pdf.extractText("raw").split(/\s+/).join(""), operand === "supplied" ? "12⏟" : operand === "long" ? "123456789⏟" : "12345√9⏟");
    const display = pdf.getPage(0).evaluateDisplayList();
    const strokes = display.paths.slice(operand === "nested" ? 2 : 0);
    assert.ok(strokes.length > 4, "brace has shoulders and a central downward cusp");
    const points = strokes.flatMap(path => path.segments.filter(segment => segment.kind === "move" || segment.kind === "line"));
    const left = Math.min(...points.map(p => p.x)), right = Math.max(...points.map(p => p.x));
    const top = Math.max(...points.map(p => p.y)), bottom = Math.min(...points.map(p => p.y));
    assert.ok(top < Math.min(...display.glyphs.map(g => g.unicode === "√" ? g.baselineY : g.bbox[1])), "brace clears the operand descent");
    assert.ok(Math.abs(left - display.glyphs[0]!.bbox[0]) < 2);
    assert.ok(right >= Math.max(...display.glyphs.map(g => g.bbox[2])) - 2);
    assert.ok(points.some(p => Math.abs(p.x - (left + right) / 2) < 0.1 && p.y === bottom), "central cusp points down");
    assert.ok(Math.abs(top - bottom - 3.54) < 0.5, "brace height stays shallow as width grows");
    if (operand === "supplied") {
      // Attached LibreOffice WASM: 10.41pt ink width, 3.54pt height,
      // top 3.55pt below the operand baseline.
      assert.ok(Math.abs(right - left - 10.41) < 0.5);
      assert.ok(Math.abs(display.glyphs[0]!.baselineY - top - 3.55) < 0.5);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
  } finally { await fs.destroy(); }
});

for (const failure of ["other character", "unknown", "missing operand", "output limit", "cancel publication"] as const)
it(`preserves source and atomic output for underbrace ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort(new Error("cancel underbrace publication"));
    return backing.publish!(...args);
  }};
  const equation = failure === "missing operand" ? '<m:groupChr><m:groupChrPr><m:chr m:val="&#9183;"/><m:pos m:val="bot"/></m:groupChrPr></m:groupChr>'
    : bar(run("12"), failure === "other character" ? '<m:groupChrPr><m:chr m:val="x"/><m:pos m:val="bot"/></m:groupChrPr>'
      : failure === "unknown" ? '<m:groupChrPr><m:unsupported/></m:groupChrPr>' : undefined);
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

it("reserves the full underbrace descent in nested layout", () => {
  const text = {localName: "t", text: "123456", children: [], attributes: []};
  const operand = {localName: "e", text: "", children: [text], attributes: []};
  const box = docxMathBox({localName: "groupChr", text: "", attributes: [], children: [
    {localName: "groupChrPr", text: "", attributes: [], children: [
      {localName: "chr", text: "", children: [], attributes: [{localName: "val", value: "⏟"}]},
      {localName: "pos", text: "", children: [], attributes: [{localName: "val", value: "bot"}]}
    ]}, operand
  ]});
  assert.ok(box.descent > docxMathBox(operand).descent);
  for (const stroke of box.bars) {
    assert.ok(box.descent > -Math.min(stroke.y, stroke.y + (stroke.rise ?? 0)) + stroke.thickness! / 2);
  }
});
