import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const document = (body: string) => createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:default-style style:family="table-cell"><style:table-cell-properties fo:background-color="#ffffff"/></style:default-style><style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style><style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
const table = (content: string) => `<table:table><table:table-row><table:table-cell>${content}</table:table-cell><table:table-cell><text:p>Adjacent</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>Next</text:p></table:table-cell></table:table-row></table:table>`;
it("preserves the attached 24pt and 11pt ODT table cells", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-table-size.odt", import.meta.url))));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "LARGE cellPLAIN cell");
  assert.deepEqual(glyphs.map(g => g.fontSize), [...Array<number>(10).fill(24), ...Array<number>(10).fill(11)]);
});
it("preserves mixed nested sizes, paragraph boundaries and adjacent cell text", async () => {
  const pdf = await convert(document(table('<text:p text:style-name="Large">A<text:span text:style-name="Small">é&amp;<text:span>B</text:span>C</text:span>D</text:p><text:p text:style-name="Large">E</text:p>')));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Aé&BCDEAdjacentNext");
  assert.deepEqual(glyphs.slice(0, 7).map(g => g.fontSize), [24, 8, 8, 8, 8, 24, 24]);
  assert.ok(glyphs[6]!.bbox[3] < Math.min(...glyphs.slice(0, 6).map(g => g.bbox[1])));
});
it("wraps authored cell sizes and grows rows without clipping", async () => {
  const words = Array<string>(16).fill("WW").join(" ");
  const display = (await convert(document(table(`<text:p text:style-name="Large">${words}</text:p>`)))).getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.fontSize === 24);
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), words.split(" ").join(""));
  const lines = [...new Set(glyphs.map(g => g.baselineY))];
  assert.ok(lines.length > 1);
  for (let i = 1; i < lines.length; i++) assert.ok(lines[i - 1]! - lines[i]! >= 24);
  // Measure the authored cell fill; unbordered ODT cells have no frame stroke.
  const frame = display.paths.find(path => path.fillColor)!.segments[0]!;
  assert.equal(frame.kind, "rect");
  if (frame.kind !== "rect") throw new Error("Missing cell frame");
  assert.ok(glyphs.every(g => g.bbox[0] >= frame.x && g.bbox[2] <= frame.x + frame.width + 0.002 && g.bbox[1] >= frame.y && g.bbox[3] <= frame.y + frame.height));
  assert.ok(glyphs.every(g => g.bbox[1] > display.glyphs.at(-4)!.bbox[3]));
});

for (const [content, first, gap] of [
  ["<text:line-break/>A<text:line-break/>B", 27.6, 27.6],
  ["A<text:line-break/><text:line-break/>B", 0, 55.2],
  ["A<text:line-break/>B<text:line-break/>", 0, 27.6]
] as const) it(`preserves blank cell line metrics and row growth: ${content}`, async () => {
  const control = (await convert(document(table('<text:p text:style-name="Large">A<text:line-break/>B</text:p>')))).getPage(0).evaluateDisplayList().glyphs;
  const glyphs = (await convert(document(table(`<text:p text:style-name="Large">${content}</text:p>`)))).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABAdjacentNext");
  assert.ok(Math.abs(control[0]!.baselineY - glyphs[0]!.baselineY - first) < 0.002);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[1]!.baselineY - gap) < 0.002);
  assert.ok(Math.abs(control.at(-1)!.baselineY - glyphs.at(-1)!.baselineY - 27.6) < 0.002);
  assert.deepEqual(glyphs.map(g => g.fontSize), control.map(g => g.fontSize));
});

for (const failure of ["output limit", "cancel publication"] as const) it(`preserves sized ODT table source and existing output on ${failure}`, async () => {
  const input = document(table('<text:p text:style-name="Large">Marker</text:p>')), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: failure === "cancel publication" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
