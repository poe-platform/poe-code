import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import { DocxStoryLines } from "./docx-stories.js";

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2 (wrapper b72a3d5,
// self-reported LibreOffice d1c9e0e4): baseline distances from the page top.
// Three families, three sizes and body/header/footer controls; no native oracle.
const fixtures: {name: string; input: string; baselines: number[]}[] = JSON.parse(
  await readFile(new URL("./fixtures/rtf-story-line-pitch.json", import.meta.url), "utf8"));
// Absolute anchors retain the existing tenth-point PDF rounding; pitch is checked to 0.002pt.
const near = (actual: number, expected: number, tolerance = 0.101) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

for (const route of ["command", "file"] as const) for (const fixture of fixtures)
it(`matches recorded font line pitch and anchors: ${fixture.name} (${route})`, async () => {
  const story = !fixture.name.includes("-body-");
  // Repeat the same authored story on a second page to check pagination too.
  const input = new TextEncoder().encode(story ? fixture.input.slice(0, -1) + String.raw`\page Body\par}` : fixture.input);
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, story ? 2 : 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const lines = new Map<number, string>();
      for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs)
        lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
      const selected = [...lines].filter(([, text]) => text !== "Body");
      assert.deepEqual(selected.map(([, text]) => text), ["FIRST", "SECOND", "THIRD"]);
      selected.forEach(([y], index) => {
        near(792 - y, fixture.baselines[index]!);
        if (index) near(selected[index - 1]![0] - y, fixture.baselines[index]! - fixture.baselines[index - 1]!, 0.002);
      });
    }
  } finally { await fs.destroy(); }
});

it("keeps blank lines and explicit line heights in font-metric story layout", () => {
  const lines = new DocxStoryLines(468, 200);
  lines.add("FIRST\n\nSECOND", {size: 24, fontFamily: "Courier"});
  lines.endLine(48);
  assert.deepEqual(lines.lines.map(line => line.height), [27.2, 15, 48]);
});

it("bounds font-metric story lines by the available height", () => {
  const lines = new DocxStoryLines(468, 81.6);
  lines.add("FIRST\nSECOND\n", {size: 36, fontFamily: "Courier"});
  assert.deepEqual(lines.lines.map(line => line.height), [40.8, 40.8]);
  assert.throws(() => lines.add("THIRD", {size: 36, fontFamily: "Courier"}), /does not fit/);
});
