import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, alignment = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${alignment ? `<style:paragraph-properties fo:text-align="${alignment}"/>` : ""}</style:style>`;
const document = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally { await fs.destroy(); }
}

{
  it(`centers the supplied ODT automatic paragraph style (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-alignment/input.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ODT marker");
    const left = glyphs[0]!.bbox[0], right = glyphs.at(-1)!.bbox[2];
    assert.ok(Math.abs((left + right) / 2 - 306.1) < 0.2, `center=${(left + right) / 2}`);
    // LibreOffice WASM starts at 275.85; its font metrics differ slightly.
    assert.ok(Math.abs(left - 275.85) < 0.2, `left=${left}`);
  });

  it(`resolves inherited, overridden and wrapped ODT alignment (command)`, async () => {
    const repeated = Array(35).fill("wrapping").join(" ");
    const input = document('<text:p>Before</text:p><text:p text:style-name="Child">Inherited</text:p>' +
      '<text:p text:style-name="Left">Left reset</text:p><text:p text:style-name="Right">Right</text:p>' +
      '<text:p text:style-name="Start">Start reset</text:p><text:p>After</text:p>' +
      `<text:p text:style-name="Child">${repeated}</text:p><text:p text:style-name="Right">${repeated}</text:p>`,
      style("Child", "", "Parent") + style("Left", "left", "Parent") + style("Start", "start", "Parent") + style("Right", "right", "Parent"),
      style("Parent", "center") + '<style:style style:name="Parent" style:family="text"><style:paragraph-properties fo:text-align="right"/></style:style>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    const text = [...lines.values()].map(line => line.map(g => g.unicode).join(""));
    assert.deepEqual(text.slice(0, 6), ["Before", "Inherited", "Left reset", "Right", "Start reset", "After"]);
    const wrapped = (text.length - 6) / 2;
    assert.ok(wrapped > 1);
    assert.equal(text.slice(6, 6 + wrapped).join(" "), repeated);
    assert.equal(text.slice(6 + wrapped).join(" "), repeated);
    for (const [index, line] of [...lines.values()].entries()) {
      const left = line[0]!.bbox[0], right = line.at(-1)!.bbox[2];
      const center = index === 1 || index >= 6 && index < 6 + wrapped;
      const alignedRight = index === 3 || index >= 6 + wrapped;
      const actual = center ? (left + right) / 2 : alignedRight ? right : left;
      // Align logical twip widths; PDF glyph bounds have independent advances.
      const expected = center ? 306.1 : alignedRight ? 558.1 : 54.1;
      assert.ok(Math.abs(actual - expected) < (center || alignedRight ? 0.2 : 0.02), `${text[index]}: expected ${expected}, got ${actual}`);
    }
  });

  it(`uses ODT default paragraph alignment and explicit left overrides (command)`, async () => {
    const input = document('<text:p>Default</text:p><text:p text:style-name="Left">Left</text:p><text:p text:style-name="Missing">Missing</text:p>', style("Left", "left"),
      '<style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:default-style>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.ok(Math.abs((glyphs[0]!.bbox[0] + glyphs[6]!.bbox[2]) / 2 - 306.1) < 0.2);
    assert.equal(glyphs[7]!.bbox[0], 54.1);
    assert.ok(Math.abs((glyphs[11]!.bbox[0] + glyphs.at(-1)!.bbox[2]) / 2 - 306.1) < 0.2);
  });

  it(`preserves the destination on cyclic ODT paragraph inheritance (command)`, async () => {
    const previous = encode("previous PDF");
    const {result, output} = await convert(document('<text:p>Before</text:p><text:p text:style-name="A">Cycle</text:p>', style("A", "", "B") + style("B", "", "A")), "command", previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });
}

it("centers ODT paragraphs in asymmetric page margins", async () => {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${style("Center", "center")}</office:automatic-styles><office:body><office:text><text:p text:style-name="Center">Content rectangle</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="600pt" fo:page-height="800pt" fo:margin-left="90pt" fo:margin-right="30pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  assert.ok(Math.abs((glyphs[0]!.bbox[0] + glyphs.at(-1)!.bbox[2]) / 2 - 330.1) < 0.02);
});

it("resolves automatic ODT alignment without styles.xml", async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${style("Center", "center")}</office:automatic-styles><office:body><office:text><text:p text:style-name="Center">Centered</text:p></office:text></office:body></office:document-content>`)});
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  assert.ok(Math.abs((glyphs[0]!.bbox[0] + glyphs.at(-1)!.bbox[2]) / 2 - 306.1) < 0.2);
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  it(`aligned ODT preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:p text:style-name="Center">Centered</text:p>', style("Center", "center")), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel ODT PDF");
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}

for (const mode of ["fixture", "inherited", "left", "single"] as const) {
  it(`justifies ODT word gaps while preserving final lines (command, ${mode})`, async () => {
    const text = mode === "single" ? "One short line" : Array(5).fill("One two three four five six seven eight nine ten.").join(" ");
    const make = async (left: boolean) => mode === "fixture"
      ? new Uint8Array(await readFile(new URL(`./fixtures/odt-paragraph-wrap-${left ? "plain" : "justify"}.odt`, import.meta.url)))
      : document(`<text:p text:style-name="Child">${text}</text:p>`, style("Child", left || mode === "left" ? "left" : "", "Parent"), style("Parent", "justify") + '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:default-style>');
    const lines = async (left: boolean) => {
      const {result, diagnostic, output} = await convert(await make(left), "command");
      assert.equal(result.exitCode, 0, diagnostic);
      const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
      const grouped = new Map<number, (typeof glyphs)[number][]>();
      for (const glyph of glyphs) {
        const line = grouped.get(glyph.baselineY) ?? [];
        line.push(glyph); grouped.set(glyph.baselineY, line);
      }
      return [...grouped.values()];
    };
    const actual = await lines(false), original = await lines(true);
    assert.equal(actual.length, original.length);
    assert.equal(actual.length, mode === "single" ? 1 : 3);
    for (const [index, line] of actual.entries()) {
      const before = original[index]!.slice();
      if (mode !== "left") while (before.at(-1)?.unicode === " ") before.pop();
      assert.equal(line.map(g => g.unicode).join(""), before.map(g => g.unicode).join(""));
      assert.deepEqual(line.map(g => [g.fontName, g.fontSize]), before.map(g => [g.fontName, g.fontSize]));
      assert.ok(line.every((g, i) => Math.abs(g.advanceWidth - before[i]!.advanceWidth) < 0.000001));
      const expanded = index < actual.length - 1 && mode !== "left";
      if (!expanded) assert.deepEqual(line.map(g => g.matrix), before.map(g => g.matrix));
      else {
        assert.equal(line[0]!.matrix[4], 54.1);
        const last = line.at(-1)!;
        // @matbee/libreoffice-converter 2.7.2's fixture ends at 557.452/557.620, not 558,
        // and expands on both sides of spaces. Its unexpanded glyph metrics
        // differ from ours. Keep our layout/metrics and check the whole-twip
        // expansion (18/21 twips) after 12pt PDF advance quantization.
        const [beforeSpace, afterSpace] = index === 0 ? [0.444, 0.444] : [0.492, 0.54];
        const expectedRight = index === 0 ? 556.996 : 556.924;
        assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - expectedRight) < 0.02, `right edge ${last.matrix[4] + last.advanceWidth}`);
        const gaps: number[] = [];
        for (let i = 1; i < line.length; i++) {
          const extra = (line[i]!.matrix[4] - line[i - 1]!.matrix[4]) - (before[i]!.matrix[4] - before[i - 1]!.matrix[4]);
          if (line[i - 1]!.unicode === " ") {
            gaps.push(extra);
            assert.ok(Math.abs(extra - afterSpace) < 0.003, "rounded expansion after space");
          } else if (line[i]!.unicode === " ") assert.ok(Math.abs(extra - beforeSpace) < 0.003, "rounded expansion before space");
          else assert.ok(Math.abs(extra) < 0.003, "within-word positions stay unchanged");
        }
        assert.ok(gaps.length > 0 && gaps.every(gap => gap > 0 && Math.abs(gap - gaps[0]!) < 0.003), "only word gaps expand equally");
      }
    }
  });
}
