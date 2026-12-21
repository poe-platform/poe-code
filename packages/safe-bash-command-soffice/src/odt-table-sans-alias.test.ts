import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import samples from "./fixtures/odt-table-sans-alias/recorded.json" with {type: "json"};

const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-table-sans-alias/${id}.odt`, import.meta.url)));
async function convert(input: Uint8Array, failure?: "input limit" | "output limit" | "cancel publication") {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const controller = new AbortController(), reason = new Error("cancel alias table publication"), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel publication") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    let diagnostic = "";
    const pending = createSofficeCommand({limits: {maxInputBytes: input.length - (failure === "input limit" ? 1 : 0), maxOutputBytes: failure === "output limit" ? 100 : 1024 * 1024}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure) await assert.rejects(async () => pending, failure === "cancel publication" ? error => error === reason
      : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await pending).exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, support
// 45363cd37d67fe0649e423ea047246bf2a7331fa. The twelve reference pages
// cross authored family, posture and body/table; no live oracle runs here.
for (const sample of samples) it(`matches recorded authored sans glyphs and geometry: ${sample.id}`, async () => {
  const input = fixture(sample.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const pdf = PdfDocument.load(await convert(input)), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], sample.page);
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    const {font, size, x, y} = sample.glyphs[index]!;
    assert.equal(glyph.fontName, font);
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - y) < 0.001, `glyph ${index}: y=${glyph.baselineY}, expected ${y}`);
  }
  const outlines = display.glyphs.filter(g => g.unicode !== " ").map(g => g.outline?.segments.map(segment =>
    Object.fromEntries(Object.entries(segment).map(([key, value]) => [key, typeof value === "number"
      ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
  assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps alias table conversion bounded and atomic on ${failure}`, async () => {
  await convert(fixture("Liberation-Sans-bolditalic-table"), failure);
});
