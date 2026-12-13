import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import reference from "./fixtures/docx-footnote-ctl/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-footnote-ctl/${name}.docx`, import.meta.url)));
// Actual LibreOffice WASM, @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; PDF producer LibreOfficeDev 24.8.8.0.0.
// Fixtures retain document, styles, theme, settings, notes and relationships.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`selects the resolved footnote field font: ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const buffered = route === "async" || route === "sync";
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  if (!buffered) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.filter(g => g.baselineY > 692), expected = reference[name];
  const markers = body.filter(g => g.unicode === "1" || g.unicode === "2");
  const targets = expected.filter(g => g.char === "1" || g.char === "2");
  assert.deepEqual(markers.map(g => g.unicode), targets.map(g => g.char));
  for (const [index, marker] of markers.entries()) {
    const target = targets[index]!;
    assert.equal(marker.fontName.split("+").at(-1), target.font);
    assert.ok(Math.abs(marker.fontSize - target.size) < 0.01, `size ${marker.fontSize} vs ${target.size}`);
    assert.ok(Math.abs(marker.baselineY - (792 - target.origin[1]!)) < 0.2, `baseline ${792 - marker.baselineY} vs ${target.origin[1]}`);
    const bodyBaseline = body.find(g => g.unicode === "A")!.baselineY;
    const targetBaseline = expected.find(g => g.char === "A")!.origin[1]!;
    assert.ok(Math.abs((marker.baselineY - bodyBaseline) - (targetBaseline - target.origin[1]!)) < 0.2, "superscript rise");
    // The inspector includes Ts in some font paths' advance vector, while
    // other paths report the horizontal advance directly.
    const width = target.bbox[2]! - target.bbox[0]!;
    const horizontal = Math.sqrt(marker.advanceWidth ** 2 - (marker.baselineY - marker.matrix[5]) ** 2);
    assert.ok(Math.abs(marker.advanceWidth - width) < 0.1 || Math.abs(horizontal - width) < 0.1, "marker advance");
    assert.ok(Math.abs(marker.matrix[4] - target.origin[0]!) < 1.5, "marker anchor");
  }
  assert.equal(body.map(g => g.unicode).join(""), name.includes("latin") ? "Before 1 After" : name.includes("twomarkers") ? "سلام 1 After2" : name.includes("reduced") && !name.includes("literal") ? "سلام1After" : "سلام 1 After");
  const note = glyphs.filter(g => g.baselineY < 200).map(g => g.unicode).join("");
  assert.equal(note, name.includes("literal") ? "" : name.includes("twomarkers") ? "1FOOTNOTE MARKER2SECOND NOTE" : "1FOOTNOTE MARKER");
  await fs.destroy();
});


test("footnote CTL bold reset stays independent of Western bold and neighboring references", () => {
  const styles = [
    {start: 0, length: 1, bold: false, italic: false, boldCs: true, citationSize: 12, size: 7, sizeCs: 24, footnoteReference: true},
    {start: 2, length: 1, bold: true, italic: false, boldCs: false, citationSize: 12, size: 7, sizeCs: 8, footnoteReference: true}
  ];
  const shaped = docxBidiText("1 2", styles, false, new AbortController().signal, "rtl")!;
  const markers = shaped.line(0, 3).glyphs.filter(g => g.unicode !== " ");
  assert.deepEqual(markers.map(g => g.unicode), ["1", "2"]);
  assert.equal(markers[0]!.font, docxEmbeddedFont("UnicodeBold"));
  assert.equal(markers[1]!.font, docxEmbeddedFont("Unicode"));
  assert.deepEqual(markers.map(g => g.size), [13.9, 4.6]);
  assert.ok(markers[0]!.x > markers[1]!.x);
  assert.deepEqual(styles.map(style => style.size), [7, 7], "authored styles remain intact");
});
