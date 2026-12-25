import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const style = (id: string, attributes: string, base = "", isDefault = false) => `<w:style w:type="paragraph" w:styleId="${id}"${isDefault ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr><w:spacing ${attributes}/></w:pPr></w:style>`;
const defaults = (attributes: string) => `<w:docDefaults><w:pPrDefault><w:pPr><w:spacing ${attributes}/></w:pPr></w:pPrDefault></w:docDefaults>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${body}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`)
});

for (const mode of ["sync", "async", "command"] as const) {
  const convert = async (input: Uint8Array, failure?: "cancellation" | "output limit") => {
    const original = Uint8Array.from(input), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
      let stderr = "";
      const controller = new AbortController();
      if (failure === "cancellation") controller.abort();
      const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
      const execute = async () => command.execute({command: command.name, cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      const result = failure ? (await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"}), {exitCode: 1})
        : mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await execute();
      const output = mode === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
      assert.equal(Buffer.compare(files.get("/doc.docx")!, original), 0);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
      if (result.exitCode) assert.deepEqual(output, previous);
      return {...result, stderr: "stderr" in result ? result.stderr : stderr, output};
    } finally { await fs.destroy(); }
  };
  // Exact/minimum line boxes include their established baseline offset.
  if (mode !== "command") for (const [name, styles, properties, expected] of [
    ["document defaults", defaults('w:before="720" w:after="480" w:line="480"'), "", [673.3, 646.4, 583.5]],
    ["default paragraph style", style("Normal", 'w:before="720"', "", true), "", [673.3, 659.85, 610.4]],
    ["named style without default leakage", style("Normal", 'w:before="720"', "", true) + style("Named", 'w:after="480"'), '<w:pStyle w:val="Named"/>', [709.3, 695.85, 658.4]],
    ["basedOn and document defaults", defaults('w:after="480" w:line="480" w:lineRule="auto"') + style("Base", 'w:before="720" w:line="360"') + style("Middle", 'w:after="120"', "Base") + style("Child", "", "Middle"), '<w:pStyle w:val="Child"/>', [673.3, 653.15, 597]],
    ["direct zero reset", style("Normal", 'w:before="720" w:after="480" w:line="480"', "", true), '<w:spacing w:before="0" w:after="0" w:line="240"/>', [709.3, 695.85, 682.4]],
    ["partial direct override", style("Normal", 'w:before="720" w:after="480" w:line="480"', "", true), '<w:spacing w:before="0"/>', [709.3, 682.4, 631.5]],
    ["inherited exact line rule", defaults('w:line="280" w:lineRule="exact"') + style("Normal", 'w:line="360"', "", true), "", [705.6, 687.6, 669.6]],
    ["inherited minimum line rule", defaults('w:line="280" w:lineRule="atLeast"') + style("Base", 'w:line="600"') + style("Child", "", "Base"), '<w:pStyle w:val="Child"/>', [692.75, 662.75, 632.75]],
    ["direct minimum value", style("Normal", 'w:line="600" w:lineRule="atLeast"', "", true), '<w:spacing w:line="800"/>', [682.75, 642.75, 602.75]],
    ["direct minimum rule override", style("Normal", 'w:line="600" w:lineRule="atLeast"', "", true), '<w:spacing w:lineRule="auto"/>', [709.3, 695.85, 682.4]],
    ["direct minimum rule", style("Normal", 'w:line="600" w:lineRule="auto"', "", true), '<w:spacing w:lineRule="atLeast"/>', [692.75, 662.75, 632.75]],
    ["direct line rule", style("Normal", 'w:line="480" w:lineRule="exact"', "", true), '<w:spacing w:lineRule="auto"/>', [709.3, 695.85, 682.4]],
    ["unrelated style", style("Unused", 'w:before="720" w:line="480"'), "", [709.3, 695.85, 682.4]]
  ] as const) it(`resolves DOCX ${name} geometrically (${mode})`, async () => {
    const result = await convert(document(paragraph("A</w:t><w:br/><w:t>B", properties) + paragraph("C", properties), styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABC");
    glyphs.forEach((g, index) => assert.ok(Math.abs(g.baselineY - expected[index]!) < 0.002, `baseline ${index}: ${g.baselineY}, expected ${expected[index]}`));
    assert.ok(glyphs.every(g => g.matrix[4] === 72.1));
  });

  it(`applies the supplied default-style spacing (${mode})`, async () => {
    const result = await convert(readFileSync(new URL("./fixtures/style-spacing.docx", import.meta.url)));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Formatting markerSecond marker");
    assert.deepEqual([...new Set(glyphs.map(g => g.baselineY))], [673.7, 623.2]);
  });

  if (mode !== "command") for (const pageBreak of ["", "<w:pageBreakBefore/>"]) it(`preserves spacing pagination (${mode}, ${pageBreak})`, async () => {
    const attributes = 'w:before="720" w:after="240" w:line="480"';
    const body = (properties: string) => paragraph("Filler", '<w:pStyle w:val="Plain"/>').repeat(48) + paragraph("A</w:t><w:br/><w:t>B</w:t><w:br/><w:t>C", pageBreak + properties);
    const inherited = await convert(document(body(""), style("Normal", attributes, "", true) + style("Plain", "")));
    const direct = await convert(document(body(`<w:spacing ${attributes}/>`), ""));
    assert.equal(inherited.exitCode, 0, inherited.stderr); assert.equal(direct.exitCode, 0, direct.stderr);
    const geometry = (bytes: Uint8Array) => {
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, 2);
      return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]));
    };
    assert.deepEqual(geometry(inherited.output), geometry(direct.output));
  });

  for (const attributes of ['w:before="-1"', 'w:after="NaN"', 'w:line="0" w:lineRule="exact"']) it(`rejects invalid inherited spacing atomically (${mode}, ${attributes})`, async () => {
    const result = await convert(document(paragraph("A"), style("Normal", attributes, "", true)));
    assert.notEqual(result.exitCode, 0); assert.match(result.stderr, /DOCX .*spacing/);
  });
  if (mode === "command") for (const failure of ["cancellation", "output limit"] as const) it(`preserves inherited-spacing input and output on ${failure}`, async () => {
    await convert(document(paragraph("A"), style("Normal", 'w:before="720"', "", true)), failure);
  });
}
