import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

const run = (value: string) => `<m:r><m:t>${value}</m:t></m:r>`;
const fraction = `<m:f><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`;
for (const place of ["cell", "body"]) for (const size of [12, 24]) it(`aligns inline math with ${size}pt ${place} prose`, async () => {
  const pdf = (await convert(readFileSync(new URL(`./fixtures/math-table/math-relative-${place}${size}.docx`, import.meta.url))))!;
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const digit = glyphs.find(g => g.unicode === "1")!;
  // Recorded LibreOffice WASM controls; allow 0.05pt for twip rounding.
  const expected = size === 12 ? 0.274 : 4.676;
  const rise = digit.baselineY - glyphs[0]!.baselineY;
  assert.ok(Math.abs(rise - expected) < 0.05, `${rise} versus ${expected}`);
  assert.equal(digit.fontSize, 12);
  assert.equal(digit.fontName, "LiberationSerif");
  assert.ok(glyphs.find(g => g.unicode === "+")!.fontName.includes("OpenSymbol"));
});
function document(math: string, prefix = "Before ", aligned = false) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:p>${aligned ? '<w:pPr><w:jc w:val="center"/></w:pPr>' : ''}<w:r><w:t>${prefix}</w:t></w:r><m:oMath>${math}</m:oMath><w:r><w:t> after</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Adjacent</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>Following</w:t></w:r></w:p></w:body></w:document>`)});
}
async function convert(input: Uint8Array, failure?: "unsupported" | "limit" | "cancel") {
  const fs = createMemoryFuseFileSystem(), original = Uint8Array.from(input), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 8}} : {});
    const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs: {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "cancel") controller.abort(new Error("cancel publication"));
      return fs.publish!(...args);
    }}, signal: controller.signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "limit" || failure === "cancel") await assert.rejects(execute);
    else assert.equal((await execute()).exitCode, failure ? 1 : 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const output = await readFuseFile(fs, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await fs.destroy();}
}
it("renders the reported inline cell equation through SafeFS", async () => {
  const pdf = (await convert(readFileSync(new URL("./fixtures/math-table/inline.docx", import.meta.url))))!;
  assert.ok(pdf.extractText().includes("Before"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "Before1+2afterCellcontrolAftertable");
  assert.equal(glyphs.find(g => g.unicode === "1")!.fontName, "LiberationSerif");
  assert.equal(glyphs.find(g => g.unicode === "2")!.fontName, "LiberationSerif");
  assert.ok(glyphs.find(g => g.unicode === "+")!.fontName.includes("OpenSymbol"));
});
for (const aligned of [false, true]) for (const wrap of [false, true]) it(`retains cell fraction geometry and control text (wrap=${wrap}, aligned=${aligned})`, async () => {
  const prefix = wrap ? "Before words words words " : "Before ";
  const pdf = (await convert(document(fraction, prefix, aligned)))!;
  const display = pdf.getPage(0).evaluateDisplayList(), glyphs = display.glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  for (const value of ["Before", "after", "Adjacent", "Following"]) assert.ok(text.includes(value), text);
  const numerator = glyphs.find(g => g.unicode === "1")!, denominator = glyphs.find(g => g.unicode === "2")!;
  assert.ok(numerator.baselineY > denominator.baselineY + 6, "fraction remains stacked");
  assert.ok(Math.abs(numerator.matrix[4] - denominator.matrix[4]) < 2);
  assert.ok(display.paths.some(path => path.segments.some(segment => (segment.kind === "move" || segment.kind === "line") && segment.y > denominator.bbox[3] && segment.y < numerator.bbox[1])), "fraction bar separates its operands");
  const after = glyphs[text.indexOf("after")]!, before = glyphs[0]!, following = glyphs[text.indexOf("Following")]!;
  assert.ok(after.bbox[0] > numerator.bbox[2] || after.bbox[3] < denominator.bbox[1], "following prose clears fraction");
  // Font-wide extraction boxes include unused ascent and descent; compare painted outlines.
  const followingTop = Math.max(...following.outline!.segments.flatMap(segment => "y" in segment ? [segment.y] : []));
  const denominatorBottom = Math.min(...denominator.outline!.segments.flatMap(segment => "y" in segment ? [segment.y] : []));
  assert.ok(followingTop < denominatorBottom, "following paragraph clears cell");
  if (wrap) assert.ok(numerator.bbox[3] < before.bbox[1], "wrapped equation clears preceding line");
});
for (const failure of ["unsupported", "limit", "cancel"] as const) it(`preserves atomic output for cell math: ${failure}`, async () => {
  await convert(document(failure === "unsupported" ? '<m:unsupported/>' : fraction), failure);
});

for (const aligned of [false, true]) it(`rejects an equation wider than its cell (aligned=${aligned})`, async () => {
  await convert(document(run("1234567890".repeat(5)), "Before ", aligned), "unsupported");
});
