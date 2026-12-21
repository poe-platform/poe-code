import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:paragraph-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

{
  it(`preserves supplied multiline paragraph shading (command)`, async () => {
    const marked = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-layout-paragraph-background.odt", import.meta.url))), "command");
    const plain = await convert(new Uint8Array(await readFile(new URL("./fixtures/odt-layout-plain.odt", import.meta.url))), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    assert.ok(marked.paths.length > 0);
    const rects = marked.paths.flatMap(p => {
      assert.deepEqual(p.fillColor, {r: 1, g: 1, b: 0});
      return p.segments.filter(s => s.kind === "rect");
    });
    assert.ok(rects.every(r => Math.abs(r.x - 54) < 0.15 && Math.abs(r.width - 504) < 0.15));
    assert.ok(Math.abs(marked.height - Math.max(...rects.map(r => r.y + r.height)) - 53.95) < 0.15);
    assert.ok(Math.abs(marked.height - Math.min(...rects.map(r => r.y)) - 81.55) < 0.15);
  });
  for (const [name, margins, parentMargins, defaultMargins, left, right] of [
    ["left only", 'fo:margin-left="0.5in"', "", "", 89.95, 557.95],
    ["right only", 'fo:margin-right="1in"', "", "", 53.95, 485.95],
    ["both", 'fo:margin-left="0.5in" fo:margin-right="1in"', "", "", 89.95, 485.95],
    ["inherited", "", 'fo:margin-left="0.5in" fo:margin-right="1in"', "", 89.95, 485.95],
    ["zero reset", 'fo:margin-right="0pt"', 'fo:margin-right="1in"', "", 53.95, 557.95],
    ["default", "", "", 'fo:margin-right="1in"', 53.95, 485.95],
    ["default zero reset", 'fo:margin-right="0pt"', "", 'fo:margin-right="1in"', 53.95, 557.95],
  ] as const) it(`keeps multiline shading inside ${name} margins (command)`, async () => {
    // Recorded LibreOffice WASM 24.8.8.0.0 bounds for the margin controls.
    const body = '<text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p><text:p>After</text:p>';
    const styles = (paint: string) => style("Parent", "paragraph", `${parentMargins} ${paint}`) +
      style("Child", "paragraph", margins, "Parent") +
      `<style:default-style style:family="paragraph"><style:paragraph-properties ${defaultMargins}/></style:default-style>`;
    const marked = await convert(document(body, styles('fo:background-color="#ffff00"')), "command");
    const plain = await convert(document(body, styles("")), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs, "all glyphs and following text keep their positions");
    assert.equal(marked.glyphs.map(glyph => glyph.unicode).join(""), "AlphaBetaAfter");
    assert.equal(plain.paths.length, 0);
    const rects = marked.paths.flatMap(path => {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      return path.segments.filter(segment => segment.kind === "rect");
    });
    assert.equal(rects.length, 2, "only Alpha and Beta receive paragraph shading");
    for (const rect of rects) {
      assert.ok(Math.abs(rect.x - left) < 0.1, `left edge ${rect.x} != ${left}`);
      assert.ok(Math.abs(rect.x + rect.width - right) < 0.1, `right edge ${rect.x + rect.width} != ${right}`);
      assert.ok(rect.y > marked.glyphs.at(-1)!.baselineY, "After stays unfilled");
    }
  });
  it(`inherits paragraph shading through legacy transparency without moving text (command)`, async () => {
    const body = '<text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p><text:p text:style-name="Off">Clear</text:p><text:p>After</text:p>';
    const styles = (paint: string) => style("Parent", "paragraph", paint) + style("Child", "paragraph", "", "Parent") + style("Off", "paragraph", 'fo:background-color="transparent"', "Parent");
    const marked = await convert(document(body, styles('fo:background-color="#123456"')), "command");
    const plain = await convert(document(body, styles("")), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    assert.ok(marked.paths.length > 0);
    for (const path of marked.paths) assert.deepEqual(path.fillColor, {r: 18 / 255, g: 52 / 255, b: 86 / 255});
    for (const glyph of marked.glyphs) {
      const covered = marked.paths.some(p => p.segments.some(s => s.kind === "rect" && s.y < glyph.baselineY && s.y + s.height > glyph.baselineY));
      assert.equal(covered, glyph.baselineY > marked.glyphs.at(-1)!.baselineY);
    }
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves shaded paragraph source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Strike">Body</text:p>', style("Strike", "paragraph", 'fo:background-color="#000000"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel shaded paragraph conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("uses default paragraph shading across wrapped lines with separate character paint", async () => {
  const body = `<text:p>${"Wrap ".repeat(100)}<text:span text:style-name="Highlight">MARK</text:span></text:p><text:p text:style-name="Off">Clear</text:p>`;
  const styles = (paint: string) => `<style:default-style style:family="paragraph"><style:paragraph-properties ${paint}/></style:default-style>` + style("Off", "paragraph", 'fo:background-color="transparent"') + '<style:style style:name="Highlight" style:family="text"><style:text-properties fo:background-color="#ff0000"/></style:style>';
  const marked = await convert(document(body, styles('fo:background-color="#000000"')), "command");
  const plain = await convert(document(body, styles("")), "command");
  assert.deepEqual(marked.glyphs, plain.glyphs);
  const black = marked.paths.filter(p => p.fillColor?.r === 0 && p.fillColor.g === 0 && p.fillColor.b === 0);
  const red = marked.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 0 && p.fillColor.b === 0);
  assert.ok(black.length > 2);
  assert.deepEqual(red, plain.paths);
  const clear = marked.glyphs.at(-1)!;
  assert.ok(black.some(p => p.segments.some(s => s.kind === "rect" && s.y < clear.baselineY && s.y + s.height > clear.baselineY)));
});
