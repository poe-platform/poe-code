import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:kern w:val="0"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, size?: number, base = "", type = "paragraph", fallback = false) =>
  `<w:style w:type="${type}" w:styleId="${id}"${fallback ? ' w:default="1"' : ""}><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}</w:rPr></w:style>`;
const document = (body: string, styles: string, width = 12240) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${body}<w:sectPr><w:pgSz w:w="${width}"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`)
});
const defaults = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults>';

async function convert(input: Uint8Array, mode: "command" | "async" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) :
    await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
  return PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
}

for (const mode of ["command", "async", "sync"] as const) {
  it(`renders the inherited Normal font-size fixture at 24pt (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/inherited-font-size.docx", import.meta.url)));
    const pdf = await convert(input, mode);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.length > 0);
    assert.deepEqual([...new Set(glyphs.map(glyph => glyph.fontSize))], [24]);
  });

  for (const [label, definitions, paragraph, properties, surrounding, target] of [
    ["document defaults", defaults, "", "", 13, 13],
    ["default paragraph", defaults + style("Normal", 24, "", "paragraph", true), "", "", 24, 24],
    ["named paragraph", defaults + style("Normal", 24, "", "paragraph", true) + style("Named", 20), "Named", "", 20, 20],
    ["paragraph basedOn", defaults + style("Base", 24) + style("Child", undefined, "Base"), "Child", "", 24, 24],
    ["nearest paragraph size", defaults + style("Base", 24) + style("Child", 16, "Base"), "Child", "", 16, 16],
    ["character basedOn", style("Normal", 24, "", "paragraph", true) + style("Base", 18, "", "character") + style("Child", undefined, "Base", "character"), "", '<w:rStyle w:val="Child"/>', 24, 18],
    ["nearest character size", style("Normal", 24, "", "paragraph", true) + style("Base", 18, "", "character") + style("Child", 14, "Base", "character"), "", '<w:rStyle w:val="Child"/>', 24, 14],
    ["character without size", defaults + style("Named", 20) + style("Character", undefined, "", "character"), "Named", '<w:rStyle w:val="Character"/>', 20, 20],
    ["direct override", defaults + style("Named", 20) + style("Character", 24, "", "character"), "Named", '<w:rStyle w:val="Character"/><w:sz w:val="17"/>', 20, 8.5],
    ["fallback to document defaults", defaults + style("Named") + style("Character", undefined, "", "character"), "Named", '<w:rStyle w:val="Character"/>', 13, 13]
  ] as const) it(`resolves ${label} font size (${mode})`, async () => {
    const pdf = await convert(document(`<w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr>${run("Before")}${run("Target", properties)}${run("After")}</w:p>`, definitions), mode);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, glyph.fontSize]),
      [["Before", surrounding], ["Target", target], ["After", surrounding]].flatMap(([text, size]) => Array.from(text as string, char => [char, size])));
    assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  });

  it(`wraps and spaces inherited mixed sizes like direct sizes (${mode})`, async () => {
    const geometry = [];
    for (const inherited of [true, false]) {
      const properties = inherited ? '<w:rStyle w:val="Large"/>' : '<w:sz w:val="48"/>';
      const pdf = await convert(document(`<w:p>${run("A ")}${run("WW WW WW", properties)}${run(" end")}</w:p><w:p>${run("Next")}</w:p>`, inherited ? style("Large", 24, "", "character") : "", 4160), mode);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = new Map<number, string>();
      for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.deepEqual([...lines.values()].map(line => line.trimEnd()), ["A WW", "WW WW", "end", "Next"]);
      const baselines = [...lines.keys()];
      assert.ok(Math.abs(baselines[0]! - baselines[1]! - 27.6) < 0.002);
      assert.ok(Math.abs(baselines[1]! - baselines[2]! - 15.35) < 0.002);
      geometry.push(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.matrix, glyph.baselineY]));
    }
    assert.deepEqual(geometry[0], geometry[1]);
  });
}

for (const failure of ["cycle", "invalid size", "output limit", "cancellation"] as const)
it(`preserves source and existing output on inherited size ${failure}`, async () => {
  const definitions = failure === "invalid size" ? '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="1639"/></w:rPr></w:style>' :
    style("Normal", 24, failure === "cycle" ? "Normal" : "", "paragraph", true);
  const input = document(`<w:p>${run("Target")}</w:p>`, definitions), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  let stderr = "";
  const result = command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
    failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  else {
    assert.notEqual((await result).exitCode, 0);
    assert.ok(stderr.includes(failure === "cycle" ? "style inheritance cycle" : "Invalid DOCX run size"), stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
