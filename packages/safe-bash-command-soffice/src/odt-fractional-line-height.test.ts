import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = readZipArchiveEntries(await readFile(new URL("./fixtures/odt-proportional-floor/false-50.odt", import.meta.url)));
const content = new TextDecoder().decode(fixture.get("content.xml"));
assert.ok(content.includes('fo:line-height="50%"'));

// Recorded actual LibreOfficeDev 24.8.8.0.0 WASM, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The full-settings inputs match
// this existing fixture apart from line-height; first-line shrinking is false.
// Zero spellings 0%, 0.0%, and 00% match 100% pixels at 144/288/576 DPI.
// Positive sub-one values round before zero-to-normal or the positive 50% floor:
// 0.01/0.4/0.49% match 0/100%, and 0.5/0.51/0.99% match 1/50% at all three DPIs.
// Origins are points from page top. No reference converter runs in tests.
for (const route of ["command", "sync"] as const)
for (const [percent, baselines] of [
  ["0", [70.9, 91.6, 112.3]],
  ["0.0", [70.9, 91.6, 112.3]],
  ["00", [70.9, 91.6, 112.3]],
  ["0.01", [70.9, 91.6, 112.3]],
  ["0.4", [70.9, 91.6, 112.3]],
  ["0.49", [70.9, 91.6, 112.3]],
  ["0.5", [70.9, 81.25, 91.6]],
  ["0.51", [70.9, 81.25, 91.6]],
  ["0.99", [70.9, 81.25, 91.6]],
  ["1", [70.9, 81.25, 91.6]],
  ["50", [70.9, 81.25, 91.6]],
  ["50.49", [70.9, 81.25, 91.6]],
  ["50.5", [70.9, 81.5, 92.1]],
  ["50.51", [70.9, 81.5, 92.1]],
  ["51", [70.9, 81.5, 92.1]],
  ["99.49", [70.9, 91.4, 111.9]],
  ["99.5", [70.9, 91.6, 112.3]],
  ["100", [70.9, 91.6, 112.3]],
  ["100.49", [70.9, 91.6, 112.3]],
  ["100.5", [70.9, 91.8, 112.7]],
  ["101", [70.9, 91.8, 112.7]]
] as const) it(`matches recorded ODT percentage import at ${percent}% (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(fixture),
    "content.xml": encode(content.replace('fo:line-height="50%"', `fo:line-height="${percent}%"`))});
  const original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.images.length, 0); assert.equal(display.paths.length, 0);
    const ys = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
    assert.equal(ys.length, baselines.length);
    for (const [index, expected] of baselines.entries()) {
      const glyphs = display.glyphs.filter(glyph => glyph.baselineY === ys[index]);
      assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), "One two three four five six seven eight nine ten.");
      assert.ok(Math.abs(page.height - ys[index]! - expected) < 0.001, `line ${index + 1}: ${page.height - ys[index]!} != ${expected}`);
      assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
    }
    for (const glyph of display.glyphs) {
      assert.equal(glyph.fontSize, 18);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  } finally {await fs.destroy();}
});
