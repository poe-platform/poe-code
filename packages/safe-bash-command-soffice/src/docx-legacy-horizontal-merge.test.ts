import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", Uint8Array.of(1, 2, 3));
    const files = new Map([["/input.docx", input], ["/input.pdf", Uint8Array.of(1, 2, 3)]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
function fixture(groups: number[], legacy: boolean, rtl = false, continuation = "continue", content: boolean | "paragraphs" = false, alignment = "top") {
  const widths = [60, 80, 100, 70, 90].slice(0, groups.reduce((a, b) => a + b, 0));
  const cell = (column: number, properties: string, paragraphs: string) => `<w:tc><w:tcPr>${properties}<w:shd w:fill="${["FF8800", "0088FF", "00FF00", "FFFF00", "FF00FF"][column]}"/><w:tcBorders><w:top w:val="single" w:sz="8" w:color="000000"/><w:left w:val="single" w:sz="8" w:color="000000"/><w:right w:val="single" w:sz="8" w:color="000000"/></w:tcBorders><w:vAlign w:val="${alignment}"/></w:tcPr>${paragraphs}</w:tc>`;
  const continued = (text: string) => content === "paragraphs" ? paragraph("") + paragraph(text) + paragraph("") : paragraph(text);
  const normal = (row: number) => widths.map((_, col) => cell(col, "", paragraph(String.fromCharCode(65 + row * 5 + col)))).join("");
  let col = 0;
  const middle = groups.map(span => {
    const start = col; col += span;
    if (!legacy) return cell(start, `<w:gridSpan w:val="${span}"/>`, paragraph(String.fromCharCode(70 + start)) + (content ? Array.from({length: span - 1}, (_, i) => continued(String.fromCharCode(71 + start + i))).join("") : ""));
    return cell(start, '<w:hMerge w:val="restart"/>', paragraph(String.fromCharCode(70 + start))) + Array.from({length: span - 1}, (_, i) => cell(start + i + 1, `<w:hMerge${continuation ? ` w:val="${continuation}"` : ""}/>`, continued(content ? String.fromCharCode(71 + start + i) : ""))).join("");
  }).join("");
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>${rtl ? '<w:bidiVisual/>' : ""}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w * 20}"/>`).join("")}</w:tblGrid>${[normal(0), middle, normal(2)].map(row => `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${row}</w:tr>`).join("")}</w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}
for (const route of ["command", "file", "async", "sync"] as const)
for (const rtl of [false, true])
for (const [name, groups, continuation, content, alignment] of [
  ["unmerged", [1, 1, 1], "continue", false, "top"],
  ["explicit", [2, 1], "continue", false, "top"],
  ["default", [2, 1], "", false, "top"],
  ["content", [2, 1], "continue", true, "top"],
  ["three", [3], "continue", false, "top"],
  ["independent", [2, 2, 1], "", true, "center"],
  ["empty bottom", [2, 1], "", false, "bottom"],
  ["paragraph boundaries", [2, 1], "continue", "paragraphs", "center"]
] as const)
if (route === "command" || route === "sync" || name === (route === "file" ? "paragraph boundaries" : "independent"))
it(`normalizes horizontal merge ${name}, rtl=${rtl} (${route})`, async () => {
  const expected = await convert(fixture([...groups], false, rtl, continuation, content, alignment), route);
  const actual = await convert(fixture([...groups], true, rtl, continuation, content, alignment), route);
  assert.deepEqual(actual.paths, expected.paths);
  assert.deepEqual(actual.glyphs, expected.glyphs);
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves horizontal merge source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture([2, 1], true, true, "", true), previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel merged table PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});
