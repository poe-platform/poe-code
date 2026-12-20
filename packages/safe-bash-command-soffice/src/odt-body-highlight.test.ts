import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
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
  it(`preserves the supplied span background (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-layout-highlight.odt", import.meta.url)));
    const page = await convert(input, "command");
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "Before MARKER AfterAfter");
    assert.ok(page.paths.length > 0);
    for (const path of page.paths) assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
    const points = page.paths.flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [{x: s.x, y: s.y}, {x: s.x + s.width, y: s.y + s.height}] : []));
    assert.ok(Math.abs(Math.min(...points.map(p => p.x)) - 92.7) < 0.15);
    assert.ok(Math.abs(Math.max(...points.map(p => p.x)) - 144.05) < 0.15);
    assert.equal(page.height - Math.max(...points.map(p => p.y)), 54);
    assert.equal(page.height - Math.min(...points.map(p => p.y)), 67.75);
  });
  for (const shaped of [false, true]) it(`inherits, wraps and resets span backgrounds with unchanged glyphs (command, shaped=${shaped})`, async () => {
    const body = `<text:p>Before <text:span text:style-name="Child">${shaped ? "&#x200e;" : ""}${"MARKER ".repeat(30)}<text:span text:style-name="Off">CLEAR</text:span> END</text:span> After</text:p>`;
    // Courier's exact advances isolate background selection from shaped font rounding.
    const styles = (paint: string) => '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Courier New" fo:font-size="12pt"/></style:default-style>' + style("Parent", "text", paint) + style("Child", "text", "", "Parent") + style("Off", "text", 'fo:background-color="transparent"');
    const marked = await convert(document(body, styles('fo:background-color="#123456"')), "command");
    const plain = await convert(document(body, styles("")), "command");
    const appearance = (page: typeof marked) => page.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 10000) / 10000), width: Math.round(g.advanceWidth * 10000) / 10000}));
    assert.deepEqual(appearance(marked), appearance(plain));
    assert.equal(plain.paths.length, 0);
    assert.ok(new Set(marked.glyphs.map(g => g.baselineY)).size > 1);
    for (const path of marked.paths) assert.deepEqual(path.fillColor, {r: 18 / 255, g: 52 / 255, b: 86 / 255});
    const text = marked.glyphs.map(g => g.unicode).join("");
    let offset = 0;
    for (const glyph of marked.glyphs) {
      const x = glyph.matrix[4] + glyph.advanceWidth / 2;
      const covered = marked.paths.some(path => {
        const points = path.segments.flatMap(s => s.kind === "rect" ? [{x: s.x, y: s.y}, {x: s.x + s.width, y: s.y + s.height}] : []);
        return Math.min(...points.map(p => p.x)) < x && Math.max(...points.map(p => p.x)) > x && Math.min(...points.map(p => p.y)) < glyph.baselineY && Math.max(...points.map(p => p.y)) > glyph.baselineY;
      });
      if (glyph.unicode.trim()) assert.equal(covered, offset >= text.indexOf("MARKER") && offset < text.indexOf(" After") && !(offset >= text.indexOf("CLEAR") && offset < text.indexOf("CLEAR") + 5), glyph.unicode);
      offset += glyph.unicode.length;
    }
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves highlighted body source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Strike">Body</text:p>', style("Strike", "paragraph", 'fo:background-color="#000000"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel highlighted body conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
