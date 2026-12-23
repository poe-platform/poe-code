import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, resolvePageFonts } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-nbsp-mapping/wasm.json" with {type: "json"};

async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file", format = "pdf") {
  const original = Uint8Array.from(input), previous = new TextEncoder().encode("previous output");
  const files = new Map([["/input.odt", input], [`/input.${format}`, previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", format, "/input.odt"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, `/input.${format}`, previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(Uint8Array.from(files.get("/input.odt")!), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", `/input.${format}`]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    return route === "sync" || route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Exact inputs and text recorded from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned WASM/fonts.
// The independent ODT paint-origin difference is outside this mapping regression.
for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of recorded)
if (route === "command" || route === "sync" || sample.file === "odt-nonbreaking-wrap-Arial-narrow-nbsp.odt")
it(`retains recorded nonbreaking-space Unicode: ${sample.file} (${route})`, async () => {
  const input = await readFile(new URL(`./fixtures/odt-nbsp-mapping/${sample.file}`, import.meta.url));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const pdf = PdfDocument.load(await convert(input, route));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), fonts = [...resolvePageFonts(pdf.cos, page.getResourcesDict()).values()];
  const lines = new Map<number, string>();
  for (const glyph of page.evaluateDisplayList().glyphs) {
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)), [52, 102, 163]);
    // Require the mapping on the font that actually paints this glyph. Unused
    // Standard 14 resources need not carry the embedded font's Unicode map.
    const font = fonts.find(font => font.baseFont === glyph.fontName)!;
    assert.equal(font.cmap?.map.get(glyph.charCode), glyph.unicode, "painted glyphs need explicit Unicode mappings");
    const family = sample.font === "Arial" ? "LiberationSans" : sample.font === "Times New Roman" ? "LiberationSerif" : "LiberationMono";
    const style = sample.kind.endsWith("-bolditalic") ? "-BoldItalic" : sample.kind.endsWith("-italic") ? "-Italic" : sample.kind.endsWith("-bold") ? "-Bold" : "";
    assert.equal(glyph.fontName.split("+").at(-1), family + style);
  }
  assert.deepEqual([...lines.values()].map(line => line.trimEnd()), sample.text.trimEnd().split("\n").map(line => line.trimEnd()));
});

for (const format of ["docx", "rtf"]) it(`preserves editable ${format} nonbreaking spaces`, async () => {
  const sample = recorded.find(sample => sample.file === "odt-nonbreaking-wrap-Arial-wide-nbsp.odt")!;
  const input = await readFile(new URL(`./fixtures/odt-nbsp-mapping/${sample.file}`, import.meta.url));
  const files = new Map([[`/input.${format}`, await convert(input, "command", format)]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), sample.text.split("\n").join(""));
});
