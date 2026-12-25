import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "bytes", "file", "soffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = { stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }} };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
    await createSofficeCommand().execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const bytes = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  await fs.destroy();
  return PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
}

const mark = '<w:hideMark/>';
const cases = [
  {name: "omitted", left: "", right: "", exact: false},
  {name: "all", left: mark, right: mark, exact: true},
  {name: "left", left: mark, right: "", exact: false},
  {name: "right", left: "", right: mark, exact: false},
  {name: "false", left: '<w:hideMark w:val="false"/>', right: '<w:hideMark w:val="0"/>', exact: false},
  {name: "text", left: mark, right: mark, text: "X", exact: false},
  {name: "exact", left: "", right: "", exact: true},
  {name: "merge", left: mark + '<w:vMerge w:val="restart"/>', right: mark, exact: false},
  {name: "true", left: '<w:hideMark w:val="true"/>', right: '<w:hideMark w:val="1"/>', exact: true},
  {name: "on", left: '<w:hideMark w:val="on"/>', right: mark, exact: true},
  {name: "off", left: '<w:hideMark w:val="off"/>', right: mark, exact: false},
  {name: "continue", left: mark, right: mark + '<w:vMerge/>', exact: false}
];
const fixture = (height: number, entry: typeof cases[number], paragraphs?: string) => createStoredZipArchive({
  "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar>${["top", "bottom", "left", "right"].map(side => `<w:${side} w:w="0"/>`).join("")}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="${entry.name === "exact" ? "exact" : "atLeast"}"/></w:trPr>${[entry.left, entry.right].map((property, index) => `<w:tc><w:tcPr>${property}<w:shd w:fill="00FFFF"/></w:tcPr>${paragraphs ?? `<w:p>${index === 0 && entry.text ? `<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${entry.text}</w:t></w:r>` : ""}</w:p>`}</w:tc>`).join("")}</w:tr>${["Next", "Last"].map(text => `<w:tr>${[text, "Right"].map(value => `<w:tc><w:p><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${value}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`)
});
for (const route of routes) for (const height of [2, 8]) for (const entry of cases)
it(`applies hideMark only to wholly empty unmerged rows (${route}, ${height}pt, ${entry.name})`, async () => {
  const display = (await convert(fixture(height, entry), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  assert.equal(text, `${entry.text ?? ""}NextRightLastRight`);
  const frames = display.paths.flatMap(path => path.segments).filter(segment => segment.kind === "rect");
  assert.equal(frames.length, 2);
  for (const frame of frames) {
    assert.equal(frame.width, 120);
    assert.ok(Math.abs(frame.height - (entry.exact ? height : 12.65)) < 0.002);
  }
  const next = display.glyphs[text.indexOf("Next")]!, last = display.glyphs[text.indexOf("Last")]!;
  assert.ok(Math.abs(next.baselineY - (710.6 - (entry.exact ? height : 12.65))) < 0.002);
  assert.ok(Math.abs(next.baselineY - last.baselineY - 11.5) < 0.002);
});

// Actual LibreOffice WASM 2.7.2 keeps paragraph boundaries, spaces and breaks
// occupied; an empty run or bookmark within a single paragraph is still empty.
for (const route of routes) for (const height of [2, 8]) for (const [name, paragraphs, empty] of [
  ["empty run", "<w:p><w:r><w:t/></w:r></w:p>", true],
  ["two empty paragraphs", "<w:p/><w:p/>", false],
  ["bookmark", '<w:p><w:bookmarkStart w:id="1" w:name="Empty"/><w:bookmarkEnd w:id="1"/></w:p>', true],
  ["space", '<w:p><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>', false],
  ["line break", "<w:p><w:r><w:br/></w:r></w:p>", false]
] as const) it(`preserves hideMark content boundaries (${route}, ${height}pt, ${name})`, async () => {
  const displays = [];
  for (const mode of ["on", "off", "exact"]) displays.push((await convert(fixture(height, {
    name: mode, left: mode === "on" ? mark : '<w:hideMark w:val="0"/>',
    right: mode === "on" ? mark : '<w:hideMark w:val="0"/>', exact: mode === "exact"
  }, paragraphs), route))!);
  const [on, off, exact] = displays;
  for (const display of displays) assert.equal(display.glyphs.map(g => g.unicode).join(""), "NextRightLastRight");
  assert.deepEqual(on!.glyphs, (empty ? exact : off)!.glyphs);
  assert.deepEqual(on!.paths, (empty ? exact : off)!.paths);
  assert.ok(off!.glyphs[0]!.baselineY < exact!.glyphs[0]!.baselineY);
  for (const frame of exact!.paths.flatMap(path => path.segments).filter(segment => segment.kind === "rect"))
    assert.equal(frame.height, height);
});
